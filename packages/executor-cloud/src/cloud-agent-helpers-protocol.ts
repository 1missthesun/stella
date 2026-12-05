/**
 * The route a cloud task's cells reach `spawn_agent` and `stop_agent` through, via its turn broker; `history` beyond
 * the task's own thread (`history.threads()`, `{ thread }`) goes the same way, as `thread_history`.
 */
export const CLOUD_AGENT_HELPERS_PATH = "/api/cloud/agent-helpers";

/** The agent tools a cloud task calls for helpers of its own; its conversation's Stella in the cloud runs them. */
export const CLOUD_AGENT_HELPER_TOOLS = ["spawn_agent", "stop_agent"] as const;

/** Not a tool: a task's `history` query beyond its own thread, answered by its conversation's Stella in the cloud. */
export const CLOUD_THREAD_HISTORY = "thread_history";

export type CloudAgentHelperTool = (typeof CLOUD_AGENT_HELPER_TOOLS)[number] | typeof CLOUD_THREAD_HISTORY;

export const isCloudAgentHelperTool = (name: string): name is CloudAgentHelperTool =>
  (CLOUD_AGENT_HELPER_TOOLS as readonly string[]).includes(name) || name === CLOUD_THREAD_HISTORY;

export type CloudAgentHelpersRequest = {
  turnId: string;
  /** Unique within the turn: the same call replays as the same helper. */
  callId: string;
  name: CloudAgentHelperTool;
  args: Record<string, unknown>;
};

export type CloudAgentHelpersResponse = { ok: true; text: string } | { ok: false; error: string };
