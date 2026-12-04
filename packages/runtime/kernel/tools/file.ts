import { promises as fs } from "fs";
import path from "path";
import {
  TOOL_RESULT_AUTHORIZED_IMAGES,
  TOOL_RESULT_MEMORY_READ,
  type ToolContext,
  type ToolResult,
} from "./types.js";
import {
  expandHomePath,
  detectLineEnding,
  MAX_FILE_BYTES,
  normalizeToLF,
  restoreLineEndings,
  stripBom,
  toolContextHome,
} from "./utils.js";
import {
  applyAnchoredEdit,
  formatWithHashLines,
  parseAnchor,
  type AnchoredEditResult,
} from "./hashline.js";
import { isBlockedPath } from "./command-safety.js";
import { sanitizeToolVisibleText } from "./safety.js";
import { replaceFileText, withFileWriteLock } from "./file-write-lock.js";
import {
  assertMemoryRewriteFresh,
  assertMemoryWithinLimit,
  assertMemoryWriter,
  recordMemoryAbsent,
  recordMemoryRead,
  recordMemoryWrite,
} from "./memory-read-ledger.js";
import { memorySyncNoteForFile } from "../memory/memory-sync-note.js";
import {
  imageMimeTypeFromPath,
  resolveImageMimeType,
} from "../shared/image-mime.js";
import {
  getSkillReadDedupStub,
  isSkillInstructionPath,
  recordFullSkillRead,
} from "./skill-read-dedup.js";
import {
  readWorkspaceFileNoFollow,
  writeWorkspaceFileNoFollow,
} from "./workspace-file-boundary.js";
import { decodeAndValidateImage } from "./image-decode-validation.js";
import { READ_IMAGE_CAPS, READ_IMAGE_MAX_SOURCE_BYTES } from "../shared/image-caps.js";
import type { SupportedImageMediaType } from "../shared/image-payload.js";
import { formatDimensionNote, resizeImage } from "../shared/image-resize.js";
import {
  applyEditsToContent,
  applyStringReplacement,
  parseEditSpecs,
  prepareEditArguments,
} from "./edit-text.js";

const isPathInsideRoot = (candidate: string, root: string): boolean => {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

export const requireAbsoluteFilePath = (
  rawPath: unknown,
  home?: string,
): string => {
  const raw = String(rawPath ?? "");
  const expandedPath = expandHomePath(raw, home);
  if (!path.isAbsolute(expandedPath)) {
    throw new Error(
      `File tool paths must be absolute. Received relative path '${raw}'. ` +
        `Pass a full absolute path (e.g. /Users/you/projects/foo/bar.ts); ` +
        `the file tools do not resolve relative to the shell's working directory.`,
    );
  }
  return path.resolve(expandedPath);
};

export const resolveFilePath = (
  rawPath: unknown,
  context?: ToolContext,
): string => {
  const resolvedPath = requireAbsoluteFilePath(
    rawPath,
    toolContextHome(context),
  );
  const scopedRoot = context?.toolWorkspaceRoot?.trim()
    ? path.resolve(context.toolWorkspaceRoot)
    : null;

  if (scopedRoot && !isPathInsideRoot(resolvedPath, scopedRoot)) {
    throw new Error("Path is outside the shared session workspace.");
  }

  return resolvedPath;
};

const writeToolFile = async (
  filePath: string,
  content: string,
  context: ToolContext | undefined,
  expected: string | null,
): Promise<void> => {
  assertMemoryWriter(context, filePath);
  assertMemoryWithinLimit(context, filePath, expected, content);
  const scopedRoot = context?.toolWorkspaceRoot?.trim();
  if (scopedRoot) {
    await writeWorkspaceFileNoFollow(
      filePath,
      scopedRoot,
      content,
      context?.toolProcessIdentity ? { owner: context.toolProcessIdentity } : {},
    );
  } else {
    await replaceFileText(filePath, content, { expected });
  }
  recordMemoryWrite(context, filePath, expected, content);
};

export const writeTextFile = async (
  rawPath: unknown,
  content: string,
  context?: ToolContext,
): Promise<{ path: string; created: boolean }> => {
  const filePath = resolveFilePath(rawPath, context);
  const pathBlock = isBlockedPath(filePath, context);
  if (pathBlock) {
    throw new Error(pathBlock);
  }

  return withFileWriteLock(filePath, async () => {
    let previous: string | null = null;
    try {
      previous = await fs.readFile(filePath, "utf-8");
    } catch {
      previous = null;
    }
    assertMemoryRewriteFresh(context, filePath, previous);

    const finalContent =
      previous === null
        ? content
        : restoreLineEndings(
            normalizeToLF(content),
            detectLineEnding(stripBom(previous).text),
          );

    await writeToolFile(filePath, finalContent, context, previous);

    return { path: filePath, created: previous === null };
  });
};

export const replaceTextInFile = async (
  args: {
    filePath: unknown;
    oldString: string;
    newString: string;
    replaceAll?: boolean;
  },
  context?: ToolContext,
): Promise<{ path: string; replacements: number; noChange?: boolean }> => {
  const filePath = resolveFilePath(args.filePath, context);
  const replaceAll = Boolean(args.replaceAll ?? false);

  const pathBlock = isBlockedPath(filePath, context);
  if (pathBlock) {
    throw new Error(pathBlock);
  }

  return withFileWriteLock(filePath, async () => {
    let rawContent: string;
    try {
      rawContent = await fs.readFile(filePath, "utf-8");
    } catch (error) {
      throw new Error(`Error reading file: ${(error as Error).message}`);
    }

    const { bom, text: content } = stripBom(rawContent);
    const originalEnding = detectLineEnding(content);
    const applied = applyStringReplacement(
      normalizeToLF(content),
      args.oldString,
      args.newString,
      replaceAll,
    );
    if (applied.noChange) {
      return { path: filePath, replacements: 0, noChange: true };
    }

    const final = bom + restoreLineEndings(applied.content, originalEnding);
    await writeToolFile(filePath, final, context, rawContent);

    return { path: filePath, replacements: applied.replacements };
  });
};

export const applyAnchoredEditToFile = async (
  args: {
    filePath: unknown;
    anchor: unknown;
    endAnchor?: unknown;
    newText: string;
    insertAfter?: boolean;
  },
  context?: ToolContext,
): Promise<{ path: string } & AnchoredEditResult> => {
  const filePath = resolveFilePath(args.filePath, context);
  const pathBlock = isBlockedPath(filePath, context);
  if (pathBlock) {
    throw new Error(pathBlock);
  }

  const anchor = parseAnchor(args.anchor);
  const endAnchor =
    args.endAnchor === undefined ||
    args.endAnchor === null ||
    args.endAnchor === ""
      ? undefined
      : parseAnchor(args.endAnchor);

  return withFileWriteLock(filePath, async () => {
    let rawContent: string;
    try {
      rawContent = await fs.readFile(filePath, "utf-8");
    } catch (error) {
      throw new Error(`Error reading file: ${(error as Error).message}`);
    }

    const { bom, text } = stripBom(rawContent);
    const originalEnding = detectLineEnding(text);
    const normalizedContent = normalizeToLF(text);

    const applied = applyAnchoredEdit(normalizedContent, {
      anchor,
      newText: args.newText,
      ...(endAnchor ? { endAnchor } : {}),
      ...(args.insertAfter ? { insertAfter: true } : {}),
    });

    if (applied.content === normalizedContent) {
      return { path: filePath, ...applied };
    }

    const final = bom + restoreLineEndings(applied.content, originalEnding);
    await writeToolFile(filePath, final, context, rawContent);
    return { path: filePath, ...applied };
  });
};

export const applyEditsToFile = async (
  args: { filePath: unknown; edits: unknown },
  context?: ToolContext,
): Promise<{ path: string; edits: number; lines: number[] }> => {
  const filePath = resolveFilePath(args.filePath, context);
  const pathBlock = isBlockedPath(filePath, context);
  if (pathBlock) {
    throw new Error(pathBlock);
  }
  const specs = parseEditSpecs(args.edits);

  return withFileWriteLock(filePath, async () => {
    let rawContent: string;
    try {
      rawContent = await fs.readFile(filePath, "utf-8");
    } catch (error) {
      throw new Error(`Error reading file: ${(error as Error).message}`);
    }

    const { bom, text } = stripBom(rawContent);
    const originalEnding = detectLineEnding(text);
    const applied = applyEditsToContent(normalizeToLF(text), specs);
    const final = bom + restoreLineEndings(applied.content, originalEnding);
    await writeToolFile(filePath, final, context, rawContent);
    return { path: filePath, edits: specs.length, lines: applied.lines };
  });
};

const readImageResult = async (
  filePath: string,
  bytes: Buffer,
  imageMimeType: string,
): Promise<ToolResult> => {
  const decoded = await decodeAndValidateImage(bytes);
  if (!decoded || decoded.mimeType !== imageMimeType) {
    return {
      result: `Image file could not be decoded safely: ${filePath}`,
      details: { path: filePath, mimeType: imageMimeType },
    };
  }
  const resized = await resizeImage(bytes, decoded.mimeType, READ_IMAGE_CAPS);
  if (!resized) {
    return {
      result: `Image file could not be fitted to the model's image limits: ${filePath} (${decoded.width}x${decoded.height}, ${bytes.length} bytes)`,
      details: { path: filePath, mimeType: decoded.mimeType },
    };
  }
  const note = formatDimensionNote(resized, {
    bytes: bytes.length,
    mimeType: decoded.mimeType,
  });
  const data = resized.wasResized
    ? Buffer.from(resized.data, "base64")
    : bytes;
  return {
    result: `Image file: ${filePath} (${resized.originalWidth}x${resized.originalHeight})${note ? `\n${note}` : ""}`,
    details: {
      path: filePath,
      mimeType: resized.mimeType,
      width: resized.width,
      height: resized.height,
      ...(resized.wasResized
        ? {
            originalMimeType: decoded.mimeType,
            originalWidth: resized.originalWidth,
            originalHeight: resized.originalHeight,
            originalBytes: bytes.length,
          }
        : {}),
    },
    [TOOL_RESULT_AUTHORIZED_IMAGES]: [
      {
        data,
        mimeType: resized.mimeType as SupportedImageMediaType,
        sourcePath: filePath,
      },
    ],
  };
};

export const handleRead = async (
  args: Record<string, unknown>,
  context?: ToolContext,
): Promise<ToolResult> => {
  let filePath: string | null = null;
  try {
    filePath = resolveFilePath(args.file_path, context);
    const pathBlock = isBlockedPath(filePath, context);
    if (pathBlock) {
      throw new Error(pathBlock);
    }
    // A file with no extension (a pasted image saved as `01`) may be an image: its bytes decide,
    // so it gets an image's budget until they do.
    const mayBeImage =
      imageMimeTypeFromPath(filePath) !== null || path.extname(filePath) === "";
    const readBudget = mayBeImage ? READ_IMAGE_MAX_SOURCE_BYTES : MAX_FILE_BYTES;
    const scopedRoot = context?.toolWorkspaceRoot?.trim();
    const opened = scopedRoot
      ? await readWorkspaceFileNoFollow(
          filePath,
          scopedRoot,
          readBudget,
          context?.toolProcessIdentity
            ? { owner: context.toolProcessIdentity }
            : undefined,
        )
      : await (async () => {
          const stat = await fs.stat(filePath);
          if (!stat.isFile()) {
            throw new Error(`Path is not a file: ${filePath}`);
          }
          if (stat.size > readBudget) {
            throw new Error(
              `File too large to read safely (${stat.size} bytes, limit ${readBudget}): ${filePath}`,
            );
          }
          return {
            path: filePath,
            bytes: await fs.readFile(filePath),
            stat,
          };
        })();
    const stat = opened.stat;
    const header = opened.bytes.subarray(0, 12);
    const imageMimeType = resolveImageMimeType(opened.path, header);
    if (imageMimeType) {
      return await readImageResult(opened.path, opened.bytes, imageMimeType);
    }
    if (opened.bytes.length > MAX_FILE_BYTES) {
      throw new Error(
        `File too large to read safely (${opened.bytes.length} bytes, limit ${MAX_FILE_BYTES}): ${filePath}`,
      );
    }

    const skillSignature = `${stat.mtimeMs}:${stat.size}`;
    const skillDedupStub = getSkillReadDedupStub({
      filePath,
      signature: skillSignature,
      ...(context ? { context } : {}),
    });
    if (skillDedupStub) {
      return {
        result: skillDedupStub,
        details: { path: filePath, unchanged: true, dedup: true },
      };
    }

    const textFilePath = opened.path;
    const content = opened.bytes.toString("utf8");
    const offset = Number(args.offset ?? 1);
    const limit = Number(args.limit ?? 2000);
    const hasCr = content.indexOf("\r") !== -1;
    const rawNormalized = hasCr ? normalizeToLF(content) : content;
    const rawLines = rawNormalized.split("\n");
    const sanitized = sanitizeToolVisibleText(content, { codeFile: true });
    const sanitizedSame = sanitized === content;
    const displayLines = sanitizedSame
      ? rawLines
      : normalizeToLF(sanitized).split("\n");
    const formatted = formatWithHashLines(
      rawLines,
      displayLines,
      offset,
      limit,
    );
    const startLine = Math.max(1, Number.isFinite(offset) ? offset : 1);
    const safeLimit = Math.max(0, Number.isFinite(limit) ? limit : 2000);
    let servedEveryLine = false;
    if (startLine === 1) {
      if (!hasCr) {
        if (safeLimit >= rawLines.length) {
          servedEveryLine = true;
          for (let i = 0; i < rawLines.length; i++) {
            if (rawLines[i]!.length > 2000) {
              servedEveryLine = false;
              break;
            }
          }
        }
      } else {
        const contentLines = content.split("\n");
        if (safeLimit >= contentLines.length) {
          servedEveryLine = !contentLines.some((line) => line.length > 2000);
        }
      }
    }
    const linesEqual =
      sanitizedSame ||
      (rawLines.length === displayLines.length &&
        rawLines.every((line, index) => line === displayLines[index]));
    const grantWholeRead = recordMemoryRead(
      context,
      textFilePath,
      content,
      servedEveryLine && linesEqual ? formatted.body : null,
    );
    if (isSkillInstructionPath(textFilePath) && servedEveryLine) {
      recordFullSkillRead({
        filePath: textFilePath,
        signature: skillSignature,
        ...(context ? { context } : {}),
      });
    }
    return {
      result: `File: ${textFilePath}\n${formatted.header}\n\n${formatted.body}`,
      ...(grantWholeRead ? { [TOOL_RESULT_MEMORY_READ]: grantWholeRead } : {}),
    };
  } catch (error) {
    if (filePath && (error as NodeJS.ErrnoException).code === "ENOENT") {
      recordMemoryAbsent(context, filePath);
    }
    return { error: `Error reading file: ${(error as Error).message}` };
  }
};

const withMemorySyncNote = async (
  result: string,
  filePath: string,
  context: ToolContext | undefined,
): Promise<string> => {
  const note = await memorySyncNoteForFile(filePath, context?.stellaDataDir);
  return note ? `${result}\n\n${note}` : result;
};

export const handleWrite = async (
  args: Record<string, unknown>,
  context?: ToolContext,
): Promise<ToolResult> => {
  const content = String(args.content ?? "");

  try {
    const { path: filePath, created } = await writeTextFile(
      args.file_path,
      content,
      context,
    );
    return {
      result: await withMemorySyncNote(
        created ? `Created ${filePath}` : `Wrote ${filePath}`,
        filePath,
        context,
      ),
    };
  } catch (error) {
    return { error: `Error writing file: ${(error as Error).message}` };
  }
};

export const handleEdit = async (
  args: Record<string, unknown>,
  context?: ToolContext,
): Promise<ToolResult> => {
  try {
    const prepared = prepareEditArguments(args);
    if (prepared.edits !== undefined) {
      if (prepared.replace_all === true) {
        throw new Error(
          "replace_all is not supported with edits[]; make a single old_string call with replace_all=true instead.",
        );
      }
      const applied = await applyEditsToFile(
        { filePath: prepared.file_path, edits: prepared.edits },
        context,
      );
      return {
        result: await withMemorySyncNote(
          `Applied ${applied.edits} edit(s) to ${applied.path} (at line${applied.lines.length === 1 ? "" : "s"} ${applied.lines.join(", ")})`,
          applied.path,
          context,
        ),
      };
    }

    if (args.new_string === undefined || args.new_string === null) {
      throw new Error(
        'new_string is required (use "" to delete), or pass edits[] for several replacements.',
      );
    }
    const hasAnchor =
      args.anchor !== undefined && args.anchor !== null && args.anchor !== "";
    if (hasAnchor) {
      const { path: filePath, ...applied } = await applyAnchoredEditToFile(
        {
          filePath: args.file_path,
          anchor: args.anchor,
          endAnchor: args.end_anchor,
          newText: String(args.new_string ?? ""),
          insertAfter: Boolean(args.insert_after ?? false),
        },
        context,
      );
      const range =
        applied.startLine === applied.endLine
          ? `line ${applied.startLine}`
          : `lines ${applied.startLine}-${applied.endLine}`;
      const action = applied.linesRemoved === 0 ? "Inserted after" : "Replaced";
      return {
        result: await withMemorySyncNote(
          `${action} ${range} in ${filePath} (-${applied.linesRemoved}/+${applied.linesAdded} lines)`,
          filePath,
          context,
        ),
      };
    }

    const {
      path: filePath,
      replacements,
      noChange,
    } = await replaceTextInFile(
      {
        filePath: args.file_path,
        oldString: String(args.old_string ?? ""),
        newString: String(args.new_string ?? ""),
        replaceAll: Boolean(args.replace_all ?? false),
      },
      context,
    );
    if (noChange) {
      return {
        result: `Edit already applied to ${filePath}; no write was needed.`,
      };
    }
    return {
      result: await withMemorySyncNote(
        `Replaced ${replacements} occurrence(s) in ${filePath}`,
        filePath,
        context,
      ),
    };
  } catch (error) {
    return { error: (error as Error).message };
  }
};
