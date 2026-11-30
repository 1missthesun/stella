// Hands a cloud Claude Code process its claude.ai login as an access token
// only, the way the desktop does on macOS (runtime claude-code-host-login.ts).
//
// The refresh token never reaches a container: Claude Code reads the access
// token once from file descriptor 3 (`CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`)
// and, holding no refresh token, never renews it itself. The owner's store
// renews each login in one place; while the process runs, this asks for a
// newer token through the turn broker shortly before the held one ends, and
// pushes it over stdin (`update_environment_variables`). A request Anthropic
// refuses makes Claude Code wait for a pushed token
// (`CLAUDE_CODE_OAUTH_401_WAIT_MS`); its `api_retry` notice says to send one.

import crypto from "node:crypto";
import * as Effect from "effect/Effect";
import { markTurnStep } from "./turn-timing.js";
import {
  CLOUD_CLAUDE_TOKEN_BROKER_PATH,
  CLOUD_CLAUDE_TOKEN_RENEW_BEFORE_MS,
  parseCloudClaudeTokenAnswer,
  type CloudClaudeToken,
  type CloudClaudeTokenAnswer,
  type CloudClaudeTokenBrokerRequest,
} from "./claude-token-protocol.js";

/** The descriptor Claude Code reads its token from. */
export const CLOUD_CLAUDE_TOKEN_FD = 3;
/** How long a refused request waits for a pushed token before it fails. */
const REFUSED_WAIT_MS = 60_000;
/** After a renewal that gave nothing new, look again this soon. */
const RECHECK_MS = 60_000;
/** A second look after a refused request, for a renewal still being stored. */
const REFUSED_RECHECK_MS = 15_000;

export type CloudClaudeRenew = (request: {
  held: string;
  refused: boolean;
}) => Promise<CloudClaudeTokenAnswer>;

/** Renewal through the turn broker, answered by the owner's store. */
export const brokerClaudeTokenRenew =
  (args: {
    post: (route: string, body: unknown) => Promise<Response>;
    turnId: string;
    key: string;
  }): CloudClaudeRenew =>
  async ({ held, refused }) => {
    const request: CloudClaudeTokenBrokerRequest = {
      turnId: args.turnId,
      key: args.key,
      held,
      ...(refused ? { refused: true } : {}),
    };
    const response = await args.post(CLOUD_CLAUDE_TOKEN_BROKER_PATH, request);
    const answer = parseCloudClaudeTokenAnswer(await response.json().catch(() => null));
    if (!answer) {
      throw new Error(`Stella's cloud didn't answer the Claude sign-in renewal (${response.status}).`);
    }
    return answer;
  };

export type CloudClaudeLoginOutcome =
  /** The owner's store said the login ended (Anthropic refused its refresh token). */
  | { kind: "ended" }
  /** Renewal couldn't be reached or answered with an error that isn't an end. */
  | { kind: "unavailable"; message: string }
  | { kind: "ok" };

export type CloudClaudeLogin = {
  /** Environment for Claude Code: where to read the token, how long to wait for a new one, its plan. */
  env: Record<string, string>;
  /** The token to write to descriptor 3 of a process started now. */
  current(): string;
  /** Starts keeping the running process's token fresh; `write` sends one stream-json line to its stdin. */
  attach(write: (line: string) => void, options: { pushNow: boolean }): void;
  /** Reads one stdout event: true when it was the answer to a pushed token (nothing else to do with it). */
  handle(event: Record<string, unknown>): boolean;
  /** After a turn failed on its sign-in: what the store says about the login now. */
  settle(): Promise<CloudClaudeLoginOutcome>;
  close(): void;
};

export const createCloudClaudeLogin = (options: {
  initial: CloudClaudeToken;
  renew: CloudClaudeRenew;
}): CloudClaudeLogin => {
  let held = options.initial.accessToken;
  let heldExpiresAt = options.initial.expiresAt;
  let write: ((line: string) => void) | null = null;
  let timer: { interruptUnsafe: () => void } | undefined;
  let closed = false;
  let ended = false;
  let lastFailure: string | undefined;
  const pushIds = new Set<string>();

  const ask = async (refused: boolean): Promise<CloudClaudeToken | null> => {
    let answer: CloudClaudeTokenAnswer;
    try {
      answer = await options.renew({ held, refused });
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
      markTurnStep("claudeTokenRenewFailed");
      return null;
    }
    if (answer.ok) {
      lastFailure = undefined;
      return answer.token;
    }
    if (answer.reason === "ended" || answer.reason === "missing") {
      ended = true;
      markTurnStep("claudeTokenLoginEnded");
    } else {
      lastFailure = answer.message;
      markTurnStep("claudeTokenRenewUnavailable");
    }
    return null;
  };

  const sendToken = (token: string): void => {
    if (closed || !write) return;
    const requestId = `stella-login-${crypto.randomUUID()}`;
    pushIds.add(requestId);
    write(
      JSON.stringify({
        type: "update_environment_variables",
        variables: { CLAUDE_CODE_OAUTH_TOKEN: token },
        request_id: requestId,
      }),
    );
  };

  const push = (token: CloudClaudeToken | null): boolean => {
    if (closed || !write || !token || token.accessToken === held) return false;
    held = token.accessToken;
    heldExpiresAt = token.expiresAt;
    sendToken(held);
    markTurnStep("claudeTokenPushed");
    schedule();
    return true;
  };

  const schedule = (): void => {
    timer?.interruptUnsafe();
    timer = undefined;
    if (closed) return;
    const wait = Math.max(heldExpiresAt - CLOUD_CLAUDE_TOKEN_RENEW_BEFORE_MS - Date.now(), 0);
    timer = Effect.runFork(
      Effect.sleep(Math.min(wait, 2 ** 31 - 1)).pipe(
        Effect.andThen(Effect.promise(() => due())),
      ),
    );
  };

  const due = async (): Promise<void> => {
    if (closed || ended) return;
    markTurnStep("claudeTokenDue");
    if (push(await ask(false))) return;
    if (closed || ended) return;
    timer = Effect.runFork(
      Effect.sleep(RECHECK_MS).pipe(Effect.andThen(Effect.promise(() => due()))),
    );
  };

  const refused = async (): Promise<void> => {
    if (closed || ended) return;
    markTurnStep("claudeTokenRefused");
    if (push(await ask(true))) return;
    if (closed || ended) return;
    await Effect.runPromise(Effect.sleep(REFUSED_RECHECK_MS));
    if (!closed && !ended) push(await ask(true));
  };

  return {
    env: {
      CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: String(CLOUD_CLAUDE_TOKEN_FD),
      CLAUDE_CODE_OAUTH_401_WAIT_MS: String(REFUSED_WAIT_MS),
      // What Claude Code would read from a stored login; a handed-over token carries no plan.
      ...(options.initial.subscriptionType
        ? { CLAUDE_CODE_SUBSCRIPTION_TYPE: options.initial.subscriptionType }
        : {}),
      ...(options.initial.rateLimitTier
        ? { CLAUDE_CODE_RATE_LIMIT_TIER: options.initial.rateLimitTier }
        : {}),
    },
    current: () => held,
    attach(writeLine, { pushNow }) {
      write = writeLine;
      // A process kept from an earlier turn holds that turn's token: give it this one.
      if (pushNow) {
        sendToken(held);
        markTurnStep("claudeTokenPushedToKept");
      }
      schedule();
    },
    handle(event) {
      if (event.type === "control_response") {
        const response = event.response as { request_id?: unknown } | undefined;
        const id = typeof response?.request_id === "string" ? response.request_id : "";
        if (!pushIds.has(id)) return false;
        pushIds.delete(id);
        return true;
      }
      if (event.type === "system" && event.subtype === "api_retry" && event.error_status === 401) {
        void refused();
      }
      return false;
    },
    async settle() {
      if (ended) return { kind: "ended" };
      const token = await ask(true);
      if (ended) return { kind: "ended" };
      if (token) return { kind: "ok" };
      return {
        kind: "unavailable",
        message: lastFailure ?? "Stella couldn't renew this turn's Claude sign-in.",
      };
    },
    close() {
      closed = true;
      write = null;
      timer?.interruptUnsafe();
      timer = undefined;
    },
  };
};
