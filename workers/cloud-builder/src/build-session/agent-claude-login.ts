import type { RpcResponse } from "@stella/contracts/backend/protocol";
import {
  parseCloudClaudeLoginAnswer,
  type CloudClaudeLoginAnswer,
} from "@stella/executor-cloud/claude-login-protocol";
import { ownerGateStub } from "../rpc-release.js";
import type { TurnRequest } from "./shared/types.js";

const reply = (body: CloudClaudeLoginAnswer, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** A Claude turn's container asking the owner's store for its login copy, the account's lease, or handing a renewal back. */
export const serveAgentClaudeLoginRequest = async (
  env: Pick<Cloudflare.Env, "OWNER_GATES">,
  turn: Pick<TurnRequest, "ownerId" | "ownerGeneration" | "turnId">,
  body: Record<string, unknown>,
): Promise<Response> => {
  const response = (await ownerGateStub(env.OWNER_GATES, turn.ownerId).ownerCredential({
    kind: "claude",
    args: { ...body, holder: turn.turnId },
    ownerGeneration: turn.ownerGeneration,
  })) as unknown as RpcResponse;
  if (!response.ok) {
    const reason = response.error.code === "BAD_REQUEST" ? 400 : 503;
    return reply({ ok: false, reason: "unavailable", message: response.error.message.slice(0, 300) }, reason);
  }
  const answer = parseCloudClaudeLoginAnswer(response.value);
  return answer
    ? reply(answer)
    : reply({ ok: false, reason: "unavailable", message: "The Claude sign-in answer was unreadable." }, 503);
};
