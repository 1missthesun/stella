// The account's activity (`@stella/owner-store/domains/activity`, shared with a computer's own
// store), with the cloud store's write scopes.
import type { ActivitySnapshot } from "@stella/contracts/backend/activity";
import { applyTrace, createActivityDomain, readActivity as readStoredActivity } from "@stella/owner-store/domains/activity";
import type { OwnerContext, OwnerDbReader, OwnerDomain } from "../registry.js";
import { withWriteScope } from "../store.js";

export {
  ACTIVITY_MIGRATION,
  applyTrace,
  deleteConversationActivity,
} from "@stella/owner-store/domains/activity";

export const readActivity = (db: OwnerDbReader, conversationId: string, now: number): ActivitySnapshot =>
  readStoredActivity(db, conversationId, now);

const baseActivityDomain = createActivityDomain<OwnerContext>();
const baseTraceCall = baseActivityDomain.calls["activity.trace"];
const baseTraceInternal = baseActivityDomain.internal["activity.trace"];
const baseActivityView = baseActivityDomain.views["activity.get"];
type TraceCallArgs = { conversationId: string; agentId: string; line?: string; lineAt?: number; times: number[] };
const baseTraceHandler = baseTraceCall.handler as (ctx: OwnerContext, args: TraceCallArgs) => ReturnType<typeof applyTrace>;

export const activityDomain = {
  ...baseActivityDomain,
  calls: {
    ...baseActivityDomain.calls,
    "activity.trace": {
      ...baseTraceCall,
      handler: ((ctx: OwnerContext, args: TraceCallArgs) =>
        withWriteScope(ctx.db, [{ table: "activity_trace", keys: [`conv:${args.conversationId}`] }], () =>
          baseTraceHandler(ctx, args),
        )) as never,
    },
  },
  internal: {
    ...baseActivityDomain.internal,
    "activity.trace": (ctx, args) => {
      const conversationId = typeof (args as { conversationId?: unknown } | null)?.conversationId === "string"
        ? (args as { conversationId: string }).conversationId
        : null;
      return conversationId
        ? withWriteScope(ctx.db, [{ table: "activity_trace", keys: [`conv:${conversationId}`] }], () =>
            baseTraceInternal(ctx, args),
          )
        : baseTraceInternal(ctx, args);
    },
  },
  views: {
    ...baseActivityDomain.views,
    "activity.get": {
      ...baseActivityView,
      tables: ["activity_trace"],
      clock: true,
      scopes: (args) => [{ table: "activity_trace", key: `conv:${args.conversationId}` }],
    },
  },
} satisfies OwnerDomain;
