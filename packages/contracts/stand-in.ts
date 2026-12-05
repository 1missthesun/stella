/**
 * The stand-in model of a draft copy (packages/desktop-rune/scripts/session.ts run from a draft). By default a draft
 * copy's AI is this stand-in: every engine (Stella's own models, Claude Code, Antigravity) answers from a script the
 * task testing the draft writes, so its turns run through the draft's real harness (replies, tool calls, tasks and
 * helpers starting and reporting, finishing) and spend no usage. It proves plumbing, not model behaviour: the real
 * CLIs' own behaviour, prompt wording and real provider calls need the real AI (`--ai real`, lent by the Stella that
 * started the copy, pinned to each provider's smallest model with a cap on calls).
 *
 * It is only ever active in a copy session.ts starts: STELLA_DEV_HARNESS=1 (the harness identity every installed
 * launcher strips from the environment it starts Stella with, so a caller's environment can't carry it into the
 * product) with both STELLA_DRAFT_COPY=1 and STELLA_DRAFT_AI=stand-in, which the launchers strip too. Every process of
 * the copy (desktop main, the runtime worker, the stand-in CLIs) inherits all three.
 *
 * Script (JSON, re-read on every model call, so it can be edited while the copy runs):
 *   { "rules": [ { "when": "start a task", "steps": [ { "text": "On it.", "tools": [ { "name": "…", "args": { … } } ] },
 *                                                    { "text": "Started." } ] } ],
 *     "fallback": "…" }
 * A model call answers the latest incoming message (the user's, a task's brief, a report or wake), the trigger. The
 * first rule whose `when` matches it (case-insensitive substring, or /regex/flags) and whose `system` (optional, same
 * form) matches the system prompt gives the reply: step N is the Nth answer since the trigger, so a step with tools is
 * followed by the next step once their results are in. Past the last step, or with no rule matching, the reply is
 * text only (`fallback`, else "Done." past a rule's steps or a line naming the trigger), which ends the turn. In text and string args,
 * {{trigger}} is the trigger, {{result}} the latest tool result's text, and {{starter}} the thread_id of whoever started
 * this agent (where its report goes; "stella" when the prompt names none). A report quotes the brief it answers, so a
 * rule meant for the brief can match the report too: key rules on words only the message they answer has.
 *
 * `"antigravity": { "models": ["gemini-4-hydrogen"], "exhausted": ["gemini-4-neon"] }` (both optional) makes the
 * stand-in `agy` act as a Google account on a given plan: it lists only `models` (all of them when absent, as on Google
 * AI Ultra; a free account lists Gemini 4 Hydrogen only) and fails a prompt on a model in `exhausted` the way Google
 * does when that model's quota is used up.
 */

/** The harness identity session.ts sets and installed launchers strip (launcher/*: base_environment). */
export const DEV_HARNESS_ENV = "STELLA_DEV_HARNESS";
export const DRAFT_COPY_ENV = "STELLA_DRAFT_COPY";
/** "stand-in" (a draft copy's default) or "real" (the lent AI). */
export const DRAFT_AI_ENV = "STELLA_DRAFT_AI";
export const STAND_IN_SCRIPT_ENV = "STELLA_STAND_IN_SCRIPT";
/** The script's default place, under the copy's data dir. */
export const STAND_IN_SCRIPT_PARTS = ["stand-in.json"] as const;
/** Lines the stand-in logs, one per answer, so a run shows every reply came from it. */
export const STAND_IN_LOG_PREFIX = "[stand-in]";

export type StandInTool = { name: string; args?: Record<string, unknown> };
export type StandInStep = { text?: string; thinking?: string; tools?: StandInTool[] };
export type StandInRule = { when?: string; system?: string; steps: StandInStep[] };
/** The Google account the stand-in `agy` acts as: the models its plan lists, and those whose quota is used up. */
export type StandInAntigravity = { models?: string[]; exhausted?: string[] };
export type StandInScript = { rules: StandInRule[]; fallback?: string; antigravity?: StandInAntigravity };

type Env = Record<string, string | undefined>;

export const isStandInActive = (env: Env): boolean =>
  env[DEV_HARNESS_ENV] === "1" && env[DRAFT_COPY_ENV] === "1" && env[DRAFT_AI_ENV] === "stand-in";

/** Why something that reaches a real provider (voice, media) is refused in a stand-in copy. */
export const standInRefusedMessage = (what: string): string =>
  `This copy's AI is the stand-in, which answers from its script and reaches no real provider: ${what} isn't available here (start the copy with --ai real to use it).`;

const asStep = (value: unknown): StandInStep | null => {
  if (!value || typeof value !== "object") return null;
  const step = value as Record<string, unknown>;
  const tools = Array.isArray(step.tools)
    ? step.tools.flatMap((tool): StandInTool[] => {
        if (!tool || typeof tool !== "object" || typeof (tool as { name?: unknown }).name !== "string") return [];
        const args = (tool as { args?: unknown }).args;
        return [{ name: (tool as { name: string }).name, ...(args && typeof args === "object" ? { args: args as Record<string, unknown> } : {}) }];
      })
    : [];
  return {
    ...(typeof step.text === "string" ? { text: step.text } : {}),
    ...(typeof step.thinking === "string" ? { thinking: step.thinking } : {}),
    ...(tools.length ? { tools } : {}),
  };
};

/** The script, or null when it isn't one; a malformed rule is skipped rather than failing the whole script. */
export const parseStandInScript = (text: string): StandInScript | null => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const raw = value as { rules?: unknown; fallback?: unknown; antigravity?: unknown };
  const rules = (Array.isArray(raw.rules) ? raw.rules : []).flatMap((rule): StandInRule[] => {
    if (!rule || typeof rule !== "object") return [];
    const r = rule as Record<string, unknown>;
    const steps = (Array.isArray(r.steps) ? r.steps : []).map(asStep).filter((step): step is StandInStep => step !== null);
    return [{ ...(typeof r.when === "string" ? { when: r.when } : {}), ...(typeof r.system === "string" ? { system: r.system } : {}), steps }];
  });
  const strings = (list: unknown): string[] | undefined =>
    Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : undefined;
  const plan = raw.antigravity && typeof raw.antigravity === "object" ? (raw.antigravity as Record<string, unknown>) : undefined;
  const models = strings(plan?.models);
  const exhausted = strings(plan?.exhausted);
  return {
    rules,
    ...(typeof raw.fallback === "string" ? { fallback: raw.fallback } : {}),
    ...(plan ? { antigravity: { ...(models ? { models } : {}), ...(exhausted ? { exhausted } : {}) } } : {}),
  };
};

const matches = (pattern: string | undefined, text: string): boolean => {
  if (pattern === undefined || pattern === "") return true;
  const regex = /^\/(.*)\/([a-z]*)$/s.exec(pattern);
  if (regex) {
    try {
      return new RegExp(regex[1]!, regex[2]).test(text);
    } catch {
      return false;
    }
  }
  return text.toLowerCase().includes(pattern.toLowerCase());
};

const fill = (value: unknown, vars: { trigger: string; result: string; starter: string }): unknown => {
  if (typeof value === "string") {
    return value.replaceAll("{{trigger}}", vars.trigger).replaceAll("{{result}}", vars.result).replaceAll("{{starter}}", vars.starter);
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, vars));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, vars)]));
  return value;
};

export type StandInAnswer = {
  /** The step to answer with, its {{…}} filled in. No tools means this answer ends the turn. */
  step: StandInStep;
  /** Which rule answered (its index), or null for the fallback. */
  rule: number | null;
};

/**
 * What the stand-in answers: `trigger` is the latest incoming message's text, `stepIndex` how many answers it has
 * already given since that message, `result` the latest tool result's text (empty when none).
 */
export const standInAnswer = (args: {
  script: StandInScript | null;
  trigger: string;
  system?: string;
  stepIndex: number;
  result?: string;
}): StandInAnswer => {
  // Whoever started this agent, as its own prompt names them; a task's report goes there.
  const starter = /started you; its thread_id is ([\w-]+)/.exec(args.system ?? "")?.[1] ?? "stella";
  const vars = { trigger: args.trigger, result: args.result ?? "", starter };
  const rules = args.script?.rules ?? [];
  const index = rules.findIndex((rule) => matches(rule.when, args.trigger) && matches(rule.system, args.system ?? ""));
  const rule = index >= 0 ? rules[index]! : null;
  const step = rule?.steps[args.stepIndex];
  if (rule && step) return { step: fill(step, vars) as StandInStep, rule: index };
  // Past a rule's last step (it ended on tools): a closing line, since an empty answer reads as a failed one.
  if (rule && args.stepIndex > 0) return { step: { text: String(fill(args.script?.fallback ?? "Done.", vars)) }, rule: index };
  const fallback = args.script?.fallback ?? `Stand-in reply: no scripted rule matched "${args.trigger.replace(/\s+/g, " ").slice(0, 120)}".`;
  return { step: { text: String(fill(fallback, vars)) }, rule: null };
};
