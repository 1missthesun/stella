import type { RpcResponse } from "@stella/contracts/backend/protocol";
import { isCloudClaudeAccountKey } from "@stella/contracts/cloud-native-state";
import {
  parseCloudClaudeTokenAnswer,
  type CloudClaudeTokenAnswer,
} from "@stella/executor-cloud/claude-token-protocol";
import { ownerGateStub } from "../rpc-release.js";
import type { TurnRequest } from "./shared/types.js";

const reply = (body: CloudClaudeTokenAnswer, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** A running Claude turn's renewed access token, from the owner's store (the one place that renews it). */
export const serveAgentClaudeTokenRequest = async (
  env: Pick<Cloudflare.Env, "OWNER_GATES">,
  turn: Pick<TurnRequest, "ownerId" | "ownerGeneration">,
  body: Record<string, unknown>,
): Promise<Response> => {
  if (!isCloudClaudeAccountKey(body.key)) {
    return reply({ ok: false, reason: "missing", message: "No Claude account named." }, 400);
  }
  const held = typeof body.held === "string" && body.held.length <= 4_096 ? body.held : undefined;
  const response = (await ownerGateStub(env.OWNER_GATES, turn.ownerId).ownerCredential({
    kind: "claude",
    args: { key: body.key, ...(held ? { held } : {}), ...(body.refused === true ? { refused: true } : {}) },
    ownerGeneration: turn.ownerGeneration,
  })) as unknown as RpcResponse;
  if (!response.ok) {
    return reply({ ok: false, reason: "unavailable", message: response.error.message.slice(0, 300) }, 503);
  }
  const answer = parseCloudClaudeTokenAnswer(response.value);
  return answer
    ? reply(answer)
    : reply({ ok: false, reason: "unavailable", message: "The Claude sign-in answer was unreadable." }, 503);
};
