import { GATEWAY_TRACE_HEADER, type GatewayProtocol } from "@stella/contracts/gateway/api";
import { frameJson, type SseFrame } from "./assemble/sse.js";
import { toGatewayError } from "./errors.js";

const KEEPALIVE_MS = 15_000;
/** Bytes the caller may fall behind before the gateway stops reading the provider. */
const CLIENT_QUEUE_BYTES = 256 * 1024;
/** A caller that reads nothing this long with a full queue is treated as gone. */
const CLIENT_STALL_MS = 120_000;
const encoder = new TextEncoder();

const frameText = (frame: SseFrame): string =>
  `${frame.event !== undefined ? `event: ${frame.event}\n` : ""}${frame.data
    .split("\n")
    .map((line) => `data: ${line}\n`)
    .join("")}\n`;

const RESPONSES_TERMINAL_EVENTS = new Set([
  "response.completed",
  "response.incomplete",
  "response.failed",
  "error",
]);

/**
 * The frame that tells the caller's adapter the reply is over (its stop
 * reason, its end, or the provider's own error). The gateway's verdict on the
 * whole stream decides whether it is ever sent.
 */
const isTerminalFrame = (protocol: GatewayProtocol, frame: SseFrame): boolean => {
  switch (protocol) {
    case "anthropic-messages": {
      const type = frame.event ?? frameJson(frame)?.type;
      return type === "message_delta" || type === "message_stop" || type === "error";
    }
    case "openai-responses": {
      const type = frame.event ?? frameJson(frame)?.type;
      return typeof type === "string" && RESPONSES_TERMINAL_EVENTS.has(type);
    }
    default: {
      if (frame.data.trim() === "[DONE]") return true;
      const chunk = frameJson(frame);
      if (!chunk) return false;
      if (chunk.error !== undefined && chunk.error !== null) return true;
      return (
        Array.isArray(chunk.choices) &&
        chunk.choices.some(
          (choice) =>
            typeof choice === "object" &&
            choice !== null &&
            (choice as { finish_reason?: unknown }).finish_reason != null,
        )
      );
    }
  }
};

/**
 * The provider's own error event, so the client's adapter reports the gateway's
 * words (and retries what pi-ai calls retryable: the status rides in the text).
 */
const errorFrame = (protocol: GatewayProtocol, error: unknown): SseFrame => {
  const failure = toGatewayError(error);
  const message = `${failure.message} (gateway ${failure.status} ${failure.code})`;
  switch (protocol) {
    case "anthropic-messages":
      return {
        event: "error",
        data: JSON.stringify({
          type: "error",
          error: { type: failure.retryable ? "api_error" : "invalid_request_error", message },
        }),
        id: undefined,
      };
    case "openai-responses":
      return { event: "error", data: JSON.stringify({ type: "error", code: failure.code, message }), id: undefined };
    default:
      return { event: undefined, data: JSON.stringify({ error: { message, code: failure.code, type: failure.code } }), id: undefined };
  }
};

export type ClientStream = {
  readonly response: Response;
  /**
   * Resolves true once the caller has room for more, or false once it is gone
   * (it canceled, or it read nothing for {@link CLIENT_STALL_MS}).
   */
  drained(): Promise<boolean>;
  /** Frames before the reply's terminal frame go out now; that frame and the rest wait for the outcome. */
  send(frames: readonly SseFrame[]): void;
  /** The gateway settled the reply as served: its terminal frames go out and the stream ends. */
  succeed(): void;
  /** The reply failed: one error event instead of any terminal frame, then the stream ends. */
  fail(error: unknown): void;
};

/**
 * Hands the upstream's SSE frames to the caller as they arrive. Billing,
 * assembly and the stored result still come from the whole stream; the caller
 * sees exactly one ending, decided by them. A caller that cancels or stops
 * reading ends the provider request through `onGone`.
 */
export const openClientStream = (args: {
  protocol: GatewayProtocol;
  traceId: string;
  onGone(): void;
}): ClientStream => {
  const { protocol } = args;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let done = false;
  let held: SseFrame[] | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const waiters = new Set<(open: boolean) => void>();
  const settleWaiters = (open: boolean): void => {
    for (const waiter of waiters) waiter(open);
    waiters.clear();
  };
  const stop = (): void => {
    done = true;
    if (timer !== undefined) clearInterval(timer);
    settleWaiters(false);
  };
  const gone = (): void => {
    if (done) return;
    stop();
    args.onGone();
  };
  const write = (text: string): void => {
    if (done || !controller) return;
    try {
      controller.enqueue(encoder.encode(text));
    } catch {
      gone();
    }
  };
  const end = (): void => {
    if (done) return;
    stop();
    try {
      controller?.close();
    } catch {
      // Already closed by the reader.
    }
  };
  const body = new ReadableStream<Uint8Array>(
    {
      start(c) {
        controller = c;
        timer = setInterval(() => {
          if ((controller?.desiredSize ?? 0) > 0) write(": keepalive\n\n");
        }, KEEPALIVE_MS);
      },
      pull() {
        settleWaiters(true);
      },
      cancel() {
        gone();
      },
    },
    { highWaterMark: CLIENT_QUEUE_BYTES, size: (chunk) => chunk.byteLength },
  );
  return {
    response: new Response(body, {
      status: 200,
      headers: {
        "cache-control": "no-store, no-transform",
        "content-type": "text/event-stream; charset=utf-8",
        [GATEWAY_TRACE_HEADER]: args.traceId,
      },
    }),
    drained: () => {
      if (done) return Promise.resolve(false);
      if ((controller?.desiredSize ?? 0) > 0) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        const stalled = setTimeout(() => {
          waiters.delete(settle);
          resolve(false);
          if (done) return;
          try {
            controller?.error(new Error("The caller stopped reading the model stream."));
          } catch {
            // Already errored or closed.
          }
          gone();
        }, CLIENT_STALL_MS);
        const settle = (open: boolean): void => {
          clearTimeout(stalled);
          resolve(open);
        };
        waiters.add(settle);
      });
    },
    send: (frames) => {
      if (done) return;
      let text = "";
      for (const frame of frames) {
        if (held === null && isTerminalFrame(protocol, frame)) held = [];
        if (held !== null) held.push(frame);
        else text += frameText(frame);
      }
      if (text) write(text);
    },
    succeed: () => {
      if (held?.length) write(held.map(frameText).join(""));
      held = null;
      end();
    },
    fail: (error) => {
      held = null;
      write(frameText(errorFrame(protocol, error)));
      end();
    },
  };
};
