import { createHash } from "node:crypto";
import path from "node:path";

import { memoryFileLimitError } from "@stella/node-shared/memory/memory-client.js";

import { memoryPathForFile } from "../memory/memory-sync-note.js";
import { FileChangedError } from "./file-write-lock.js";
import type { ToolContext } from "./types.js";

const MAX_ENTRIES = 2_000;

/** The version of each memory file an agent last saw in full, by agent and path. */
const seen = new Map<string, string>();

const sha256 = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

const scopeOf = (context: ToolContext | undefined): string | null => {
  if (!context?.conversationId) return null;
  const agentId = context.agentId?.trim();
  return (
    agentId ||
    `${context.conversationId}:${context.agentType?.trim() || "unknown"}`
  );
};

const keyFor = (
  context: ToolContext | undefined,
  filePath: string,
): { key: string; memoryPath: string } | null => {
  const memoryPath = memoryPathForFile(filePath, context?.stellaDataDir);
  if (!memoryPath) return null;
  const scope = scopeOf(context);
  return scope
    ? { key: `${scope}\u0000${path.resolve(filePath)}`, memoryPath }
    : null;
};

const remember = (key: string, version: string): void => {
  seen.delete(key);
  seen.set(key, version);
  while (seen.size > MAX_ENTRIES) {
    const oldest = seen.keys().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
};

export const recordMemoryRead = (
  context: ToolContext | undefined,
  filePath: string,
  content: string,
): void => {
  const entry = keyFor(context, filePath);
  if (entry) remember(entry.key, sha256(content));
};

export class MemoryNotReadError extends Error {
  constructor(filePath: string) {
    super(
      `${filePath} is a memory file other agents also change. Read it first, then write the whole file from what you read; nothing was written.`,
    );
    this.name = "MemoryNotReadError";
  }
}

/**
 * Checks a whole-file replacement of a memory file against the version this agent last read, so a rewrite
 * composed from an old read can't erase a change another writer made since. Called inside the path's write lock.
 */
export const assertMemoryRewriteFresh = (
  context: ToolContext | undefined,
  filePath: string,
  current: string | null,
): void => {
  if (current === null) return;
  const entry = keyFor(context, filePath);
  if (!entry) return;
  const read = seen.get(entry.key);
  if (read === undefined) throw new MemoryNotReadError(filePath);
  if (read !== sha256(current)) throw new FileChangedError(filePath);
};

/** Refuses a tool write that grows a capped memory file past the memory API's limit. */
export const assertMemoryWithinLimit = (
  context: ToolContext | undefined,
  filePath: string,
  before: string | null,
  after: string,
): void => {
  const memoryPath = memoryPathForFile(filePath, context?.stellaDataDir);
  if (!memoryPath) return;
  const error = memoryFileLimitError(memoryPath, before, after);
  if (error) throw new Error(error);
};

/**
 * After a tool wrote a memory file: the agent knows the result only when it had seen the version it changed,
 * so an edit made on top of someone else's newer change leaves its next whole-file rewrite needing a fresh Read.
 */
export const recordMemoryWrite = (
  context: ToolContext | undefined,
  filePath: string,
  before: string | null,
  after: string,
): void => {
  const entry = keyFor(context, filePath);
  if (!entry) return;
  const read = seen.get(entry.key);
  if (before === null || (read !== undefined && read === sha256(before))) {
    remember(entry.key, sha256(after));
  } else {
    seen.delete(entry.key);
  }
};
