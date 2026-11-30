// A cloud task's `steps` tool hands its step ops to its turn broker, which keeps them in the account's
// activity store (`activity.steps`) for every device showing the task.
import type { StepOp, TaskStep } from "@stella/contracts/backend/activity";

export const CLOUD_ACTIVITY_PATH = "/api/cloud/activity";

export type CloudStepsRequest = { turnId: string; ops: StepOp[] };

export type CloudStepsResponse = { ok: true; steps: TaskStep[] } | { ok: false; error: string };
