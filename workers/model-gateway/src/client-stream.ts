import { GATEWAY_TRACE_HEADER, type GatewayProtocol } from "@stella/contracts/gateway/api";
import type { SseFrame } from "./assemble/sse.js";
import { toGatewayError } from "./errors.js";

const KEEPALIVE_MS = 15_000;
const encoder = new TextEncoder();

const frameText = (frame: SseFrame): string =>
  `${frame.event !== undefined ? `event: ${frame.event}\n` : ""}${frame.data
    .split("\n")
    .map((line) => `data: ${line}\n`)
    .join("")}\n`;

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
  send(frame: SseFrame): void;
  close(): void;
  fail(error: unknown): void;
};

/**
 * Hands the upstream's SSE frames to the caller as they arrive. Billing,
 * assembly and the stored result still come from the whole stream; this is
 * only the early copy the caller reads while the model is still writing.
 */
export const openClientStream = (protocol: GatewayProtocol, traceId: string): ClientStream => {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let done = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const write = (text: string): void => {
    if (done || !controller) return;
    try {
      controller.enqueue(encoder.encode(text));
    } catch {
      done = true;
    }
  };
  const end = (): void => {
    if (done) return;
    done = true;
    if (timer !== undefined) clearInterval(timer);
    try {
      controller?.close();
    } catch {
      // Already closed by the reader.
    }
  };
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      timer = setInterval(() => write(": keepalive\n\n"), KEEPALIVE_MS);
    },
    cancel() {
      done = true;
      if (timer !== undefined) clearInterval(timer);
    },
  });
  return {
    response: new Response(body, {
      status: 200,
      headers: {
        "cache-control": "no-store, no-transform",
        "content-type": "text/event-stream; charset=utf-8",
        [GATEWAY_TRACE_HEADER]: traceId,
      },
    }),
    send: (frame) => write(frameText(frame)),
    close: end,
    fail: (error) => {
      write(frameText(errorFrame(protocol, error)));
      end();
    },
  };
};
