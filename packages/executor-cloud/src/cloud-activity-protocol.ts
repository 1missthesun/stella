// A cloud task's trace (its line and actions, read off its own calls by the executor) goes to its turn
// broker, which keeps it in the account's activity store (`activity.trace`) for every device showing the task.
import type { TraceUpdate } from "@stella/contracts/backend/activity";

export const CLOUD_ACTIVITY_PATH = "/api/cloud/activity";

export type CloudTraceRequest = { turnId: string; trace: TraceUpdate };

/** `steps` answers executors from before the checklist's removal, which read it. */
export type CloudTraceResponse = { ok: true; steps?: readonly never[] } | { ok: false; error: string };