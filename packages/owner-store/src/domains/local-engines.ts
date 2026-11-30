// A computer's own model choice, for when no one is signed in: the account's `engines.get` and
// `engines.setExecution` (`@stella/contracts/backend/engines`) over the model in the computer's
// preferences, so a device's model picker in one of its chats sets the model that computer runs.
// Engine sign-ins stay on the computer: it lists no connections.
import { isLegacyCloudExecution, type CloudExecutionSelection } from "@stella/contracts/agent-engine";
import type { EngineSettings } from "@stella/contracts/backend/engines";
import { isAccountProviderId, isComputerOnlyProviderId } from "@stella/contracts/backend/providers";
import { normalizeReasoningEffortLevel } from "@stella/contracts/reasoning-effort";
import { empty, object, string } from "../args.js";
import { RpcError } from "../errors.js";
import { enforceOwnerRateLimit } from "../rate-limit.js";
import type { CoreDomain, OwnerDbReader } from "../core.js";

/** The computer's model, as its host reads and changes it. */
export type LocalEngineSource = {
  /** Applies a choice to the computer's preferences; returns the choice they hold now. */
  setExecution(execution: CloudExecutionSelection): CloudExecutionSelection | null;
};

const STELLA_DEFAULT: CloudExecutionSelection = { engine: "stella", provider: "stella", model: "stella/default", reasoningEffort: "medium" };
const MAX_FIELD = 512;

type Row = { selection: string | null; selected_at: number };

const selectionOf = (db: OwnerDbReader): { selection: CloudExecutionSelection | null; selectedAt: number | null } => {
  const row = db.one<Row>("SELECT selection, selected_at FROM local_engine WHERE id = 1");
  if (!row) return { selection: null, selectedAt: null };
  return { selection: row.selection ? (JSON.parse(row.selection) as CloudExecutionSelection) : null, selectedAt: row.selected_at };
};

const record = (db: { one: OwnerDbReader["one"]; run(sql: string, ...params: unknown[]): unknown }, selection: CloudExecutionSelection | null, now: number) => {
  const json = selection ? JSON.stringify(selection) : null;
  const row = db.one<Row>("SELECT selection, selected_at FROM local_engine WHERE id = 1");
  if (row && row.selection === json) return;
  db.run(
    `INSERT INTO local_engine (id, selection, selected_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET selection = excluded.selection, selected_at = excluded.selected_at`,
    json,
    now,
  );
};

const parseExecution = (value: unknown, path = "execution"): CloudExecutionSelection => {
  const raw = object({ engine: string({ max: MAX_FIELD }), provider: string({ max: MAX_FIELD }), model: string({ min: 1, max: MAX_FIELD }), reasoningEffort: string({ min: 1, max: MAX_FIELD }) })(value, path);
  const pair = `${raw.engine}/${raw.provider}`;
  const known =
    pair === "stella/stella" ||
    pair === "anthropic/anthropic" ||
    pair === "chatgpt/chatgpt" ||
    (raw.engine === "provider" && (isAccountProviderId(raw.provider) || isComputerOnlyProviderId(raw.provider)));
  if (!known || !raw.model.trim()) throw new RpcError("BAD_REQUEST", `${path} isn't a model this computer can run.`);
  return {
    engine: raw.engine,
    provider: raw.provider,
    model: raw.model.trim(),
    reasoningEffort: raw.reasoningEffort === "none" ? "none" : normalizeReasoningEffortLevel(raw.reasoningEffort),
  } as CloudExecutionSelection;
};

export const createLocalEngines = (source: LocalEngineSource): CoreDomain => ({
  name: "localEngines",
  migrations: [
    {
      id: "localEngines.1-init",
      statements: [
        `CREATE TABLE local_engine (
           id INTEGER PRIMARY KEY CHECK (id = 1),
           selection TEXT,
           selected_at INTEGER NOT NULL
         )`,
      ],
    },
  ],
  calls: {
    "engines.setExecution": {
      scope: "owner",
      parse: object({ execution: parseExecution }),
      handler: (ctx, args) => {
        enforceOwnerRateLimit(ctx.db, ctx.now, "engines.setExecution", { count: 60, windowMs: 60_000 }, "Too many model changes. Please wait a moment.");
        record(ctx.db, source.setExecution(args.execution), ctx.now);
        return null;
      },
    },
  },
  views: {
    "engines.get": {
      parse: empty(),
      read: (ctx): EngineSettings => {
        const { selection, selectedAt } = selectionOf(ctx.db);
        const chosen = selection ?? STELLA_DEFAULT;
        return {
          execution: isLegacyCloudExecution(chosen) ? chosen : { ...STELLA_DEFAULT, reasoningEffort: chosen.reasoningEffort },
          ...(selection ? { selection } : {}),
          selectedAt,
          connections: [],
          chatGptRegistrations: [],
        };
      },
    },
  },
  internal: {
    /** The computer's own preferences changed (its pickers, or a turn): the model they hold now. */
    "engines.observe": (ctx, args) => {
      record(ctx.db, (args as { selection?: CloudExecutionSelection | null }).selection ?? null, ctx.now);
      return null;
    },
  },
});
