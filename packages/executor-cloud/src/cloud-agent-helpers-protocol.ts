/** The route a cloud task's cells reach `spawn_agent`, `agent_status` and `stop_agent` through, via its turn broker. */
export const CLOUD_AGENT_HELPERS_PATH = "/api/cloud/agent-helpers";

/** The agent tools a cloud task calls for helpers of its own; its conversation's Stella in the cloud runs them. */
export const CLOUD_AGENT_HELPER_TOOLS = ["spawn_agent", "agent_status", "stop_agent"] as const;

export type CloudAgentHelperTool = (typeof CLOUD_AGENT_HELPER_TOOLS)[number];

export const isCloudAgentHelperTool = (name: string): name is CloudAgentHelperTool =>
  (CLOUD_AGENT_HELPER_TOOLS as readonly string[]).includes(name);

export type CloudAgentHelpersRequest = {
  turnId: string;
  /** Unique within the turn: the same call replays as the same helper. */
  callId: string;
  name: CloudAgentHelperTool;
  args: Record<string, unknown>;
};

export type CloudAgentHelpersResponse = { ok: true; text: string } | { ok: false; error: string };