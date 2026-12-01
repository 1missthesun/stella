// A computer's own models, for when no one is signed in: the account's `engines.*` and `providers.*`
// (`@stella/contracts/backend/engines`, `providers`) over the computer's preferences, sign-ins and
// runtime catalog, so a device's model picker in one of its chats shows what that computer can run
// and sets the model it runs. Sign-ins themselves stay on the computer: a device sees which engines
// and providers it is signed in to, never their credentials, and can't connect or remove any.
import { isLegacyCloudExecution, type CloudExecutionSelection } from "@stella/contracts/agent-engine";
import type { EngineConnection, EngineSettings } from "@stella/contracts/backend/engines";
import { isAccountProviderId, isComputerOnlyProviderId, type AccountProvider, type ProviderModel, type ProviderSettings } from "@stella/contracts/backend/providers";
import { getProviderDisplayName } from "@stella/contracts/provider-display";
import { normalizeReasoningEffortLevel } from "@stella/contracts/reasoning-effort";
import { empty, literal, object, string } from "../args.js";
import { RpcError } from "../errors.js";
import { enforceOwnerRateLimit } from "../rate-limit.js";
import type { CoreDomain, OwnerDbReader } from "../core.js";

/** What this computer can run beyond Stella's own models, as its host last found it. */
export type LocalModelOffer = {
  /** Signed in to Claude Code here. */
  claudeCode: boolean;
  /** Signed in to a ChatGPT plan here. */
  chatGpt: boolean;
  /** Its providers with a key or sign-in here (or none needed), besides the engines' own. */
  /** `last4` names an API key as the account does, by its last four characters; the key never leaves. */
  providers: Array<{ id: string; method: "api_key" | "oauth"; last4?: string }>;
};

export type EngineModel = { id: string; name: string; description?: string };

/** The computer's models, as its host reads and changes them. */
export type LocalEngineSource = {
  /** Applies a choice to the computer's preferences; returns the choice they hold now. */
  setExecution(execution: CloudExecutionSelection): CloudExecutionSelection | null;
  /** Changes only the effort of the choice the computer's preferences hold now; returns that choice, or null when it can't take it. */
  setReasoningEffort(reasoningEffort: CloudExecutionSelection["reasoningEffort"]): CloudExecutionSelection | null;
  /** The models an engine offers on this computer (Claude Code's, or its ChatGPT plan's). */
  engineModels(provider: "chatgpt" | "anthropic"): Promise<EngineModel[]>;
  /** One provider's models in this computer's catalog. */
  providerModels(provider: string): Promise<ProviderModel[]>;
};

const NO_OFFER: LocalModelOffer = { claudeCode: false, chatGpt: false, providers: [] };

const STELLA_DEFAULT: CloudExecutionSelection = { engine: "stella", provider: "stella", model: "stella/default", reasoningEffort: "medium" };
const MAX_FIELD = 512;

type Row = { selection: string | null; selected_at: number };
type OfferRow = { offer: string; updated_at: number };

const offerOf = (db: OwnerDbReader): { offer: LocalModelOffer; updatedAt: number } => {
  const row = db.one<OfferRow>("SELECT offer, updated_at FROM local_model_offer WHERE id = 1");
  return row ? { offer: JSON.parse(row.offer) as LocalModelOffer, updatedAt: row.updated_at } : { offer: NO_OFFER, updatedAt: 0 };
};

/** The engines this computer is signed in to, as the account names a connection; it is their one place. */
const connectionsOf = (offer: LocalModelOffer, updatedAt: number): EngineConnection[] => [
  ...(offer.claudeCode
    ? [{ provider: "anthropic" as const, accountId: "local", label: "Claude Code", active: true, places: [{ kind: "device" as const, deviceId: "local", isDefault: true, active: true, updatedAt }], updatedAt }]
    : []),
  ...(offer.chatGpt ? [{ provider: "chatgpt" as const, accountId: "local", label: "ChatGPT", active: true, updatedAt }] : []),
];

const providerOf = (entry: LocalModelOffer["providers"][number], updatedAt: number): AccountProvider => {
  const label = getProviderDisplayName(entry.id);
  const connected = entry.method === "oauth" ? "Signed in" : entry.last4 ? `API key ending ${entry.last4}` : "API key";
  return { id: entry.id, label, authMethods: [], connection: { method: entry.method, status: "ok", label: connected, updatedAt } };
};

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
    {
      id: "localEngines.2-offer",
      statements: [
        `CREATE TABLE local_model_offer (
           id INTEGER PRIMARY KEY CHECK (id = 1),
           offer TEXT NOT NULL,
           updated_at INTEGER NOT NULL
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
    "engines.setReasoningEffort": {
      scope: "owner",
      parse: object({
        reasoningEffort: (value: unknown, path?: string): CloudExecutionSelection["reasoningEffort"] => {
          const raw = string({ min: 1, max: MAX_FIELD })(value, path);
          return raw === "none" ? "none" : normalizeReasoningEffortLevel(raw);
        },
      }),
      handler: (ctx, args) => {
        enforceOwnerRateLimit(ctx.db, ctx.now, "engines.setExecution", { count: 60, windowMs: 60_000 }, "Too many model changes. Please wait a moment.");
        const selection = source.setReasoningEffort(args.reasoningEffort);
        if (!selection) throw new RpcError("CONFLICT", "This computer's model can't take an effort.");
        record(ctx.db, selection, ctx.now);
        return { selection };
      },
    },
    "engines.listModels": {
      scope: "owner",
      parse: object({ provider: literal("chatgpt", "anthropic") }),
      handler: async (ctx, args) => {
        enforceOwnerRateLimit(ctx.db, ctx.now, "engines.listModels", { count: 60, windowMs: 60_000 }, "Too many model list requests. Please wait a moment.");
        const { offer } = offerOf(ctx.db);
        if (!(args.provider === "anthropic" ? offer.claudeCode : offer.chatGpt)) return null;
        return { models: await source.engineModels(args.provider) };
      },
    },
    "providers.listModels": {
      scope: "owner",
      parse: object({ provider: string({ min: 1, max: 64 }) }),
      handler: async (ctx, args) => {
        enforceOwnerRateLimit(ctx.db, ctx.now, "providers.listModels", { count: 60, windowMs: 60_000 }, "Too many model list requests. Please wait a moment.");
        if (!offerOf(ctx.db).offer.providers.some((entry) => entry.id === args.provider)) {
          throw new RpcError("NOT_FOUND", `This computer isn't signed in to ${getProviderDisplayName(args.provider)}.`);
        }
        return { models: await source.providerModels(args.provider) };
      },
    },
  },
  views: {
    "engines.get": {
      parse: empty(),
      read: (ctx): EngineSettings => {
        const { selection, selectedAt } = selectionOf(ctx.db);
        const { offer, updatedAt } = offerOf(ctx.db);
        const chosen = selection ?? STELLA_DEFAULT;
        return {
          execution: isLegacyCloudExecution(chosen) ? chosen : { ...STELLA_DEFAULT, reasoningEffort: chosen.reasoningEffort },
          ...(selection ? { selection } : {}),
          selectedAt,
          connections: connectionsOf(offer, updatedAt),
          chatGptRegistrations: [],
        };
      },
    },
    "providers.get": {
      parse: empty(),
      read: (ctx): ProviderSettings => {
        const { offer, updatedAt } = offerOf(ctx.db);
        return { providers: offer.providers.map((entry) => providerOf(entry, updatedAt)) };
      },
    },
  },
  internal: {
    /** The computer's own preferences changed (its pickers, or a turn): the model they hold now. */
    "engines.observe": (ctx, args) => {
      record(ctx.db, (args as { selection?: CloudExecutionSelection | null }).selection ?? null, ctx.now);
      return null;
    },
    /** The host found what this computer can run (at start, and when its sign-ins or catalog change). */
    "engines.observeOffer": (ctx, args) => {
      const json = JSON.stringify((args as { offer: LocalModelOffer }).offer);
      const row = ctx.db.one<OfferRow>("SELECT offer, updated_at FROM local_model_offer WHERE id = 1");
      if (row?.offer === json) return null;
      ctx.db.run(
        `INSERT INTO local_model_offer (id, offer, updated_at) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET offer = excluded.offer, updated_at = excluded.updated_at`,
        json,
        ctx.now,
      );
      return null;
    },
  },
});
