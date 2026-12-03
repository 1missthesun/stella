export const CLOUD_AGENT_MESSAGE_PATH = "/api/cloud/agent-message";
export const CLOUD_AGENT_MESSAGE_TOOL = "send_message";

export type CloudAgentMessageRequest =
  | {
      turnId: string;
      callId: string;
      to: string;
      message?: string;
      done?: boolean;
    }
  /** Read-only: what can still wake the task (helpers at work, these teammates still at work). Sends nothing. */
  | { turnId: string; wakers: true; teammates: string[] }
  /** Receipt: the model took in these steered messages (owner command ids), so the owner stops holding them. */
  | { turnId: string; admitted: string[] }
  /** An automatic notice to the task's starter about this run (contracts/long-run); the owner words and delivers it. */
  | { turnId: string; notice: CloudLongRunNotice };

export type CloudLongRunNotice = {
  /** Stable per run and notice, so a retry delivers it once. */
  key: string;
  ranMs: number;
  toolCalls: number;
  resets: number;
  stalledResets: number;
  stalled?: true;
};

export type CloudAgentMessageResponse =
  | {
      ok: true;
      text: string;
      starter: boolean;
      wakers?: string[];
      /** With wakers: the asking turn started one of the helpers or schedules among them. */
      startedWork?: true;
    }
  | { ok: false; error: string };
