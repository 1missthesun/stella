import { CODE_PINNED_TOOLS } from "@stella/contracts/code-nested-tools";
import { rankTools } from "./tool-search-rank.js";

export type DemotedToolCatalogEntry = {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  resultSchema?: Record<string, unknown>;
  approval?: unknown;
  sideEffects?: unknown;
  reversible?: boolean;
  annotations?: Record<string, unknown>;
  label?: string;
  workingText?: string;
  demoted?: {
    searchTerms?: readonly string[];
    requiredConnectorProvider?: string;
  };
};

export type ToolSearchResult = {
  name: string;
  signature: string;
  description?: string;
};

export type ToolDescription = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  invocation: string;
  outputSchema?: Record<string, unknown>;
  resultSchema?: Record<string, unknown>;
  approval?: unknown;
  sideEffects?: unknown;
  reversible?: boolean;
  annotations?: Record<string, unknown>;
  label?: string;
  workingText?: string;
};

const MAX_SCHEMA_RENDER_DEPTH = 6;
const MAX_COMMENT_CHARS = 120;
const MAX_UNION_MEMBERS = 8;
const MAX_SEARCH_SIGNATURE_CHARS = 2000;
const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export const DEFAULT_CATALOG_TOKEN_BUDGET = 2000;

const renderKey = (key: string): string =>
  IDENTIFIER_RE.test(key) ? key : JSON.stringify(key);

const renderLiteral = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "unknown";
  } catch {
    return "unknown";
  }
};

const dedupeUnion = (parts: string[]): string => {
  const unique = [...new Set(parts.filter((part) => part.length > 0))];
  if (unique.length === 0) return "unknown";
  if (unique.length > MAX_UNION_MEMBERS) {
    return [...unique.slice(0, MAX_UNION_MEMBERS), "…"].join(" | ");
  }
  return unique.join(" | ");
};

const renderSchema = (schema: unknown, depth: number): string => {
  if (depth > MAX_SCHEMA_RENDER_DEPTH) return "unknown";
  if (schema === true) return "unknown";
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return "unknown";
  }
  const record = schema as Record<string, unknown>;
  if ("const" in record) return renderLiteral(record.const);
  if (Array.isArray(record.enum)) {
    return dedupeUnion(record.enum.map(renderLiteral));
  }
  const variants = Array.isArray(record.anyOf)
    ? record.anyOf
    : Array.isArray(record.oneOf)
      ? record.oneOf
      : null;
  // An object whose variants only pick required fields (web: exactly one of query or url) renders as one
  // object type per variant, each with the shared properties and that variant's required and forbidden keys.
  if (variants && record.properties && typeof record.properties === "object") {
    const { anyOf: _anyOf, oneOf: _oneOf, ...base } = record;
    const baseProperties = record.properties as Record<string, unknown>;
    const baseRequired = Array.isArray(record.required) ? record.required : [];
    return dedupeUnion(
      variants.map((variant) => {
        const part =
          variant && typeof variant === "object" && !Array.isArray(variant)
            ? (variant as Record<string, unknown>)
            : {};
        const not = part.not as { required?: unknown } | undefined;
        const forbidden = new Set(Array.isArray(not?.required) ? not.required : []);
        const properties = Object.fromEntries(
          Object.entries({
            ...baseProperties,
            ...((part.properties as Record<string, unknown> | undefined) ?? {}),
          }).filter(([key]) => !forbidden.has(key)),
        );
        return schemaToTs(
          {
            ...base,
            type: "object",
            properties,
            required: [...baseRequired, ...(Array.isArray(part.required) ? part.required : [])],
          },
          depth + 1,
        );
      }),
    );
  }
  if (variants) {
    return dedupeUnion(
      variants.map((variant) => schemaToTs(variant, depth + 1)),
    );
  }
  const type = record.type;
  if (Array.isArray(type)) {
    return dedupeUnion(
      type.map((entry) => schemaToTs({ ...record, type: entry }, depth + 1)),
    );
  }
  switch (type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array": {
      const items = schemaToTs(record.items, depth + 1);
      return `Array<${items}>`;
    }
    case "object": {
      const properties =
        record.properties &&
        typeof record.properties === "object" &&
        !Array.isArray(record.properties)
          ? (record.properties as Record<string, unknown>)
          : null;
      if (!properties || Object.keys(properties).length === 0) {
        return "Record<string, unknown>";
      }
      const required = new Set(
        Array.isArray(record.required)
          ? record.required.filter(
              (entry): entry is string => typeof entry === "string",
            )
          : [],
      );
      const fields = Object.entries(properties).map(
        ([key, propertySchema]) =>
          `${renderKey(key)}${required.has(key) ? "" : "?"}: ${schemaToTs(propertySchema, depth + 1)}`,
      );
      return `{ ${fields.join("; ")} }`;
    }
    default:
      return "unknown";
  }
};

export const schemaToTs = (schema: unknown, depth = 0): string => {
  try {
    return renderSchema(schema, depth);
  } catch {
    return "unknown";
  }
};

export const renderToolSignature = (tool: {
  name: string;
  parameters?: Record<string, unknown>;
}): string => {
  try {
    return `tools.${tool.name}(input: ${schemaToTs(tool.parameters)}): Promise<unknown>`;
  } catch {
    return `tools.${tool.name}(input: unknown): Promise<unknown>`;
  }
};

const firstDescriptionLine = (
  description: unknown,
  maxChars = MAX_COMMENT_CHARS,
): string => {
  if (typeof description !== "string") return "";
  const line = description.split("\n", 1)[0]?.trim() ?? "";
  if (line.length <= maxChars) return line;
  return `${line.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
};

const namespaceOf = (tool: DemotedToolCatalogEntry): string => {
  const provider = tool.demoted?.requiredConnectorProvider;
  if (typeof provider === "string" && provider.length > 0) return provider;
  const head = tool.name.split("_", 1)[0];
  return head && head.length > 0 ? head : tool.name;
};

type CatalogBlock = {
  tool: DemotedToolCatalogEntry;
  text: string;
  cost: number;
};

const renderToolBlock = (tool: DemotedToolCatalogEntry): CatalogBlock => {
  const comment = firstDescriptionLine(tool.description);
  const lines = comment ? [`// ${comment}`] : [];
  lines.push(renderToolSignature(tool));
  const text = lines.join("\n");
  return { tool, text, cost: estimateTokens(`${text}\n`) };
};

export const buildCatalogSection = (
  demoted: readonly DemotedToolCatalogEntry[],
  budgetTokens = DEFAULT_CATALOG_TOKEN_BUDGET,
): string => {
  try {
    const valid = (demoted ?? []).filter(
      (tool): tool is DemotedToolCatalogEntry =>
        Boolean(tool) && typeof tool.name === "string" && tool.name.length > 0,
    );
    if (valid.length === 0) return "";

    const namespaces = new Map<string, CatalogBlock[]>();
    for (const tool of valid) {
      const namespace = namespaceOf(tool);
      const queue = namespaces.get(namespace) ?? [];
      queue.push(renderToolBlock(tool));
      namespaces.set(namespace, queue);
    }
    for (const queue of namespaces.values()) {
      queue.sort(
        (left, right) =>
          left.cost - right.cost ||
          left.tool.name.localeCompare(right.tool.name),
      );
    }

    const namespaceNames = [...namespaces.keys()].sort((left, right) =>
      left.localeCompare(right),
    );
    const shown = new Map<string, CatalogBlock[]>(
      namespaceNames.map((name) => [name, []]),
    );
    let remaining = Number.isFinite(budgetTokens)
      ? Math.max(0, budgetTokens)
      : DEFAULT_CATALOG_TOKEN_BUDGET;
    for (const name of namespaceNames) {
      const total = namespaces.get(name)?.length ?? 0;
      const stubEstimate = estimateTokens(
        `- ${name} (${total} tool${total === 1 ? "" : "s"}, ${total} shown)\n`,
      );
      remaining = Math.max(0, remaining - stubEstimate);
    }
    const rotation = namespaceNames.filter(
      (name) => (namespaces.get(name)?.length ?? 0) > 0,
    );
    const cursors = new Map<string, number>(rotation.map((name) => [name, 0]));
    let active = [...rotation];
    while (active.length > 0) {
      const next: string[] = [];
      for (const name of active) {
        const queue = namespaces.get(name) ?? [];
        const cursor = cursors.get(name) ?? 0;
        const block = queue[cursor];
        if (!block) continue;
        if (block.cost > remaining) {
          continue;
        }
        remaining -= block.cost;
        shown.get(name)?.push(block);
        cursors.set(name, cursor + 1);
        if (cursor + 1 < queue.length) next.push(name);
      }
      active = next;
    }

    const shownCount = [...shown.values()].reduce(
      (sum, blocks) => sum + blocks.length,
      0,
    );
    const total = valid.length;
    const header =
      shownCount === total
        ? `## Demoted tools (COMPLETE — all ${total} shown; call via tools.<name> inside code)`
        : `## Demoted tools (PARTIAL — ${shownCount} of ${total} shown; find the rest with await tools.$search({ query }))`;

    const lines: string[] = [header];
    for (const name of namespaceNames) {
      const totalInNamespace = namespaces.get(name)?.length ?? 0;
      const shownBlocks = [...(shown.get(name) ?? [])].sort((left, right) =>
        left.tool.name.localeCompare(right.tool.name),
      );
      lines.push(
        `- ${name} (${totalInNamespace} tool${totalInNamespace === 1 ? "" : "s"}, ${shownBlocks.length} shown)`,
      );
      for (const block of shownBlocks) lines.push(block.text);
    }
    return lines.join("\n");
  } catch {
    return "";
  }
};

const clampSearchLimit = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return 6;
  return Math.max(1, Math.min(12, Math.floor(value)));
};

const toSearchResult = (tool: DemotedToolCatalogEntry): ToolSearchResult => {
  const description = firstDescriptionLine(tool.description, 200);
  const rendered = renderToolSignature(tool);
  const signature =
    rendered.length > MAX_SEARCH_SIGNATURE_CHARS
      ? `${rendered.slice(0, MAX_SEARCH_SIGNATURE_CHARS - 1)}…`
      : rendered;
  return {
    name: tool.name,
    signature,
    ...(description ? { description } : {}),
  };
};

export const searchToolCatalog = (
  tools: readonly DemotedToolCatalogEntry[],
  query: string,
  limit?: number,
): ToolSearchResult[] => {
  try {
    const valid = (tools ?? []).filter(
      (tool): tool is DemotedToolCatalogEntry =>
        Boolean(tool) && typeof tool.name === "string" && tool.name.length > 0,
    );
    const normalized =
      typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!normalized) return [];
    const exact = valid.filter(
      (tool) => tool.name.toLowerCase() === normalized,
    );
    if (exact.length > 0) return exact.map(toSearchResult);
    return rankTools(valid, query, clampSearchLimit(limit)).map(
      toSearchResult,
    );
  } catch {
    return [];
  }
};

export const describeToolCatalogEntry = (
  tool: DemotedToolCatalogEntry & {
    description: string;
    parameters: Record<string, unknown>;
  },
): ToolDescription => ({
  name: tool.name,
  description: tool.description,
  inputSchema: tool.parameters,
  invocation: `tools.${tool.name}(args)`,
  ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
  ...(tool.resultSchema ? { resultSchema: tool.resultSchema } : {}),
  ...(tool.approval !== undefined ? { approval: tool.approval } : {}),
  ...(tool.sideEffects !== undefined ? { sideEffects: tool.sideEffects } : {}),
  ...(tool.reversible !== undefined ? { reversible: tool.reversible } : {}),
  ...(tool.annotations ? { annotations: tool.annotations } : {}),
  ...(tool.label ? { label: tool.label } : {}),
  ...(tool.workingText ? { workingText: tool.workingText } : {}),
});

export const DEMOTED_WORKFLOW_TEXT =
  'Some tools are callable only here, as tools.<name>(args); they are listed below. Do not guess tool names.';

export const ALL_TOOLS_WORKFLOW_TEXT =
  "Every tool runs inside this one, as JavaScript: await tools.<name>({ ...input }) with one object argument. Do several steps in one call (loops, Promise.all over independent calls) and return only what you need to see. Names and inputs are exactly as listed; a wrong one fails with the closest real tool and its signature.";

/** Whether a `code` description carries every tool (the all-tools catalog), so a CLI engine needs none of its own. */
export const codeCarriesAllTools = (description: string | undefined): boolean =>
  typeof description === "string" && description.includes(`\n\n${ALL_TOOLS_WORKFLOW_TEXT}`);

/** Each pinned tool in full: its whole description's first line and its complete signature. */
const pinnedSection = (tools: readonly DemotedToolCatalogEntry[]): string =>
  tools
    .map((tool) => {
      const comment = firstDescriptionLine(tool.description, 400);
      return `${comment ? `// ${comment}\n` : ""}${renderToolSignature(tool)}`;
    })
    .join("\n");

export const buildDemotedCodeSuffix = (
  demotedTools: readonly DemotedToolCatalogEntry[],
  options: { allTools?: boolean } = {},
): string => {
  if (demotedTools.length === 0) return "";
  if (!options.allTools) return `\n\n${DEMOTED_WORKFLOW_TEXT}\n\n${buildCatalogSection(demotedTools)}`;
  const pinned = CODE_PINNED_TOOLS.flatMap((name) => demotedTools.filter((tool) => tool.name === name));
  const rest = demotedTools.filter((tool) => !CODE_PINNED_TOOLS.includes(tool.name));
  return [
    `\n\n${ALL_TOOLS_WORKFLOW_TEXT}`,
    pinned.length > 0 ? `## Core tools\n${pinnedSection(pinned)}` : "",
    rest.length > 0 ? buildCatalogSection(rest).replace(/^## Demoted tools/, "## More tools") : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};

/** Claude Code cuts an MCP tool description off at 2048 characters. */
const CLAUDE_CODE_DESCRIPTION_LIMIT = 2000;
const CODE_PROMPT_HEADING = "# The `code` tool";
const CODE_PROMPT_POINTER =
  "More of this tool's documentation, including every tool callable only inside it, is in your system prompt under \"The `code` tool\".";

export const fitCodeDescriptionForClaudeCode = <
  T extends { name: string; description: string },
>(
  tools: readonly T[],
  systemPrompt: string,
): { tools: T[]; systemPrompt: string } => {
  const code = tools.find((tool) => tool.name === "code");
  if (!code || code.description.length <= CLAUDE_CODE_DESCRIPTION_LIMIT) {
    return { tools: [...tools], systemPrompt };
  }
  const full = code.description;
  const catalogAt =
    [DEMOTED_WORKFLOW_TEXT, ALL_TOOLS_WORKFLOW_TEXT]
      .map((text) => full.indexOf(`\n\n${text}`))
      .find((at) => at >= 0) ?? -1;
  const contract = catalogAt >= 0 ? full.slice(0, catalogAt) : full;
  const contractFits =
    contract.length + CODE_PROMPT_POINTER.length + 2 <=
    CLAUDE_CODE_DESCRIPTION_LIMIT;
  const moved = contractFits ? full.slice(catalogAt + 2) : full;
  const kept = contractFits
    ? `${contract}\n\n${CODE_PROMPT_POINTER}`
    : `${firstDescriptionLine(contract, 600) || "Run JavaScript."}\n\n${CODE_PROMPT_POINTER}`;
  return {
    tools: tools.map((tool) =>
      tool === code ? { ...tool, description: kept } : tool,
    ),
    systemPrompt: `${systemPrompt.trimEnd()}\n\n${CODE_PROMPT_HEADING}\n\n${moved}`,
  };
};
