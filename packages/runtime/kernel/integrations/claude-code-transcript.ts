import { createHash, randomUUID } from "node:crypto";
import type { AssistantMessage, ImageContent, Message, TextContent } from "@earendil-works/pi-ai";
import { isSilentReplyText, SILENT_REPLY_MARKER } from "@stella/contracts/reply-refs";
import { sanitizeInlineImagePayload } from "../shared/image-payload.js";
import { isImageRef } from "../shared/image-ref.js";

export type ClaudeCodeTranscriptMeta = { sessionId: string; cwd: string; version: string };

type Block = Record<string, unknown>;
type Turn = { role: "user" | "assistant"; results: Block[]; content: Block[]; model?: string };

const TOOL_ID = /^[A-Za-z0-9_-]{1,64}$/;

const toolId = (id: string): string =>
  TOOL_ID.test(id) ? id : `toolu_${createHash("sha256").update(id).digest("hex").slice(0, 24)}`;

const toolName = (name: string): string => {
  const safe = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  return safe || "tool";
};

/**
 * An image as Claude Code sends it, or a note in its place. The API refuses a whole request for one image it can't
 * decode, and Claude Code then drops it with an "API Error" of its own, so only a complete PNG, JPEG, GIF or WebP
 * within the API's size goes in as an image. A stored-image reference (`stella-r2-image:`) is a pointer, not bytes:
 * it goes in as an image only once whoever can reach the storage has turned it back into bytes.
 */
export const claudeCodeImageBlock = (image: { data: string; mimeType: string }, path?: string): Block => {
  const clean = isImageRef(image.data) ? null : sanitizeInlineImagePayload(image.data, image.mimeType);
  if (clean) return { type: "image", source: { type: "base64", media_type: clean.mediaType, data: clean.data } };
  const why = isImageRef(image.data)
    ? "its bytes are kept in Stella's storage and could not be loaded here"
    : "it could not be decoded as a valid image";
  return {
    type: "text",
    text: `[Image${path ? ` ${path}` : ""} left out: ${why}.${path ? " Read that file again if you need to see it." : ""}]`,
  };
};

const blocksOf = (content: string | readonly (TextContent | ImageContent)[], path?: string): Block[] =>
  typeof content === "string"
    ? content.trim()
      ? [{ type: "text", text: content }]
      : []
    : content.flatMap((part): Block[] =>
        part.type === "text"
          ? part.text.trim()
            ? [{ type: "text", text: part.text }]
            : []
          : [claudeCodeImageBlock(part, path)],
      );

const PATH_ARGUMENTS = ["file_path", "path", "filePath", "drivePath"] as const;

const pathArgument = (args: Record<string, unknown> | undefined): string | undefined => {
  for (const key of PATH_ARGUMENTS) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
};

/**
 * A reply that said only "nothing to post" in an older form (Claude Code's own
 * "No response requested." placeholder, which models then copied) goes back as
 * the marker, so the rebuilt session shows how a silent turn is written.
 */
const replyText = (text: string): string => (isSilentReplyText(text) ? SILENT_REPLY_MARKER : text);

const turnsOf = (
  messages: readonly Message[],
  name: (tool: string) => string,
  keepsThinking: (message: AssistantMessage) => boolean,
): Turn[] => {
  const turns: Turn[] = [];
  const paths = new Map<string, string>();
  let pending = new Set<string>();
  const userTurn = (): Turn => {
    const last = turns.at(-1);
    if (last?.role === "user") return last;
    const turn: Turn = { role: "user", results: [], content: [] };
    turns.push(turn);
    return turn;
  };
  const settle = () => {
    if (pending.size === 0) return;
    const turn = userTurn();
    for (const id of pending) {
      turn.results.push({ type: "tool_result", tool_use_id: id, content: "No result was recorded for this call.", is_error: true });
    }
    pending = new Set();
  };
  for (const message of messages) {
    switch (message.role) {
      case "system":
        break;
      case "user": {
        const blocks = blocksOf(message.content);
        if (blocks.length > 0) userTurn().content.push(...blocks);
        break;
      }
      case "toolResult": {
        const id = toolId(message.toolCallId);
        const blocks = blocksOf(message.content, paths.get(message.toolCallId));
        if (pending.delete(id)) {
          userTurn().results.push({
            type: "tool_result",
            tool_use_id: id,
            content: blocks.length > 0 ? blocks : "(no output)",
            ...(message.isError ? { is_error: true } : {}),
          });
        } else if (blocks.length > 0) {
          userTurn().content.push({ type: "text", text: `[${message.toolName} result]` }, ...blocks);
        }
        break;
      }
      case "assistant": {
        settle();
        const blocks: Block[] = [];
        const last = turns.at(-1);
        const merged = last?.role === "assistant";
        const thinking = !merged && keepsThinking(message);
        for (const part of message.content) {
          if (part.type === "thinking" && thinking && part.thinkingSignature) {
            blocks.push(
              part.redacted
                ? { type: "redacted_thinking", data: part.thinkingSignature }
                : { type: "thinking", thinking: part.thinking, signature: part.thinkingSignature },
            );
          }
          if (part.type === "text" && part.text.trim()) blocks.push({ type: "text", text: replyText(part.text) });
          if (part.type === "toolCall") {
            const path = pathArgument(part.arguments);
            if (path) paths.set(part.id, path);
            const id = toolId(part.id);
            pending.add(id);
            blocks.push({ type: "tool_use", id, name: name(part.name), input: part.arguments ?? {} });
          }
        }
        if (!blocks.some((block) => block.type !== "thinking" && block.type !== "redacted_thinking")) break;
        if (merged) last.content.push(...blocks);
        else turns.push({ role: "assistant", results: [], content: blocks, model: message.responseModel || message.model });
        break;
      }
    }
  }
  settle();
  if (turns[0]?.role === "assistant") turns.unshift({ role: "user", results: [], content: [{ type: "text", text: "(The conversation continues.)" }] });
  return turns;
};

export const claudeCodeTranscript = (
  messages: readonly Message[],
  meta: ClaudeCodeTranscriptMeta,
  toolNameOf: (tool: string) => string,
  keepsThinking: (message: AssistantMessage) => boolean = () => false,
): string => {
  const timestamp = new Date().toISOString();
  let parentUuid: string | null = null;
  const lines: string[] = [];
  turnsOf(messages, (tool) => toolName(toolNameOf(tool)), keepsThinking).forEach((turn, index) => {
    const uuid = randomUUID();
    const content = [...turn.results, ...turn.content];
    const message =
      turn.role === "user"
        ? { role: "user", content }
        : {
            id: `msg_stella_${index}`,
            type: "message",
            role: "assistant",
            model: turn.model || "claude",
            content,
            stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          };
    lines.push(
      JSON.stringify({
        parentUuid,
        isSidechain: false,
        userType: "external",
        cwd: meta.cwd,
        sessionId: meta.sessionId,
        version: meta.version,
        type: turn.role,
        message,
        uuid,
        timestamp,
      }),
    );
    parentUuid = uuid;
  });
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
};
