import { fetchWithInactivity, REQUEST_BUDGET_MS } from "@stella/contracts/request-deadline";
import { promises as fsPromises } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resizeImage } from "../../kernel/shared/image-resize.js";
import {
  resolveImageCaps,
  type ImageCapTarget,
  type ImageCaps,
} from "../../kernel/shared/image-caps.js";
import {
  detectImageMimeTypeFromBytes,
  imageMimeTypeFromPath,
} from "../../kernel/shared/image-mime.js";
import { parseBase64DataUrl } from "../../kernel/shared/image-payload.js";
import type { RuntimeAttachmentRef } from "@stella/contracts/protocol";
import { createRuntimeLogger } from "../../kernel/debug.js";

const logger = createRuntimeLogger("worker.server");

export const asTrimmedString = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const HTTP_URL_RE = /^https?:\/\//i;
const IMAGE_MATERIALIZE_CONCURRENCY = 4;

export type MaterializedImageAttachment = {
  index: number;
  attachment: RuntimeAttachmentRef;
};

const normalizeAttachmentMimeType = (
  value: string | null | undefined,
): string => value?.split(";")[0]?.trim().toLowerCase() ?? "";

const isImageMimeType = (mimeType: string): boolean =>
  mimeType.startsWith("image/");

const materializeImageBytes = async (
  bytes: Buffer,
  mimeType: string,
  caps?: ImageCaps,
): Promise<{ url: string; mimeType: string }> => {
  try {
    const resized = await resizeImage(bytes, mimeType, caps);
    if (resized) {
      return {
        url: `data:${resized.mimeType};base64,${resized.data}`,
        mimeType: resized.mimeType,
      };
    }
  } catch {
  }
  return {
    url: `data:${mimeType};base64,${bytes.toString("base64")}`,
    mimeType,
  };
};

const resizeImageDataUrl = async (
  dataUrl: string,
  base64Start: number,
  mimeType: string,
  caps?: ImageCaps,
): Promise<{ url: string; mimeType: string }> => {
  try {
    const resized = await resizeImage(
      Buffer.from(dataUrl.slice(base64Start), "base64"),
      mimeType,
      caps,
    );
    if (!resized?.wasResized) return { url: dataUrl, mimeType };
    return {
      url: `data:${resized.mimeType};base64,${resized.data}`,
      mimeType: resized.mimeType,
    };
  } catch {
    return { url: dataUrl, mimeType };
  }
};

const FILE_URL_RE = /^file:\/\//i;

const isLocalFileAttachmentUrl = (url: string): boolean =>
  FILE_URL_RE.test(url) || path.isAbsolute(url);

const materializeLocalFileImage = async (
  url: string,
  caps?: ImageCaps,
): Promise<RuntimeAttachmentRef | null> => {
  const filePath = FILE_URL_RE.test(url) ? fileURLToPath(url) : url;
  const data = await fsPromises.readFile(filePath);
  const mimeType =
    detectImageMimeTypeFromBytes(data) ?? imageMimeTypeFromPath(filePath);
  if (!mimeType) {
    return null;
  }
  const resized = await resizeImage(data, mimeType, caps);
  if (resized) {
    return {
      url: `data:${resized.mimeType};base64,${resized.data}`,
      mimeType: resized.mimeType,
    };
  }
  return {
    url: `data:${mimeType};base64,${data.toString("base64")}`,
    mimeType,
  };
};

export const materializeImageAttachments = async (
  attachments: RuntimeAttachmentRef[] | undefined,
  target?: ImageCapTarget,
): Promise<MaterializedImageAttachment[]> => {
  const list = attachments ?? [];
  if (list.length === 0) return [];
  const caps = resolveImageCaps({
    ...(target ?? {}),
    imageCount: list.length,
  });

  const processOne = async (
    index: number,
    attachment: RuntimeAttachmentRef,
  ): Promise<MaterializedImageAttachment | null> => {
    const url = asTrimmedString(attachment.url);
    if (!url) return null;

    const declaredMimeType = normalizeAttachmentMimeType(attachment.mimeType);
    if (attachment.kind === "file" || (declaredMimeType && !isImageMimeType(declaredMimeType))) {
      return null;
    }

    const identity = {
      kind: "image" as const,
      ...(attachment.name ? { name: attachment.name } : {}),
      ...(attachment.drivePath ? { drivePath: attachment.drivePath } : {}),
    };

    if (isLocalFileAttachmentUrl(url)) {
      try {
        const localImage = await materializeLocalFileImage(url, caps);
        if (localImage) {
          return { index, attachment: { ...identity, ...localImage } };
        }
      } catch (error) {
        logger.warn("startChat.attachment-materialize-failed", {
          url,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return null;
    }

    const hintedMimeType = normalizeAttachmentMimeType(attachment.mimeType);
    const parsedDataUrl = parseBase64DataUrl(url);
    if (parsedDataUrl) {
      const mimeType =
        hintedMimeType || normalizeAttachmentMimeType(parsedDataUrl.mimeType);
      if (!isImageMimeType(mimeType)) {
        return null;
      }
      const resized = await resizeImageDataUrl(
        url,
        parsedDataUrl.base64Start,
        mimeType,
        caps,
      );
      return {
        index,
        attachment: {
          ...identity,
          url: resized.url,
          mimeType: resized.mimeType,
        },
      };
    }

    if (!HTTP_URL_RE.test(url)) {
      return null;
    }
    if (hintedMimeType && !isImageMimeType(hintedMimeType)) {
      return null;
    }

    try {
      const response = await fetchWithInactivity(fetch, url, {}, {
        label: "Downloading an attachment",
        idleMs: REQUEST_BUDGET_MS.transferIdle,
      });
      if (!response.ok) {
        logger.warn("startChat.attachment-materialize-failed", {
          url,
          status: response.status,
          statusText: response.statusText,
        });
        return null;
      }

      const responseMimeType = normalizeAttachmentMimeType(
        response.headers.get("content-type"),
      );
      const mimeType = responseMimeType || hintedMimeType;
      if (!isImageMimeType(mimeType)) {
        return null;
      }

      const rawBytes = Buffer.from(await response.arrayBuffer());
      const resized = await materializeImageBytes(rawBytes, mimeType, caps);
      return {
        index,
        attachment: {
          ...identity,
          url: resized.url,
          mimeType: resized.mimeType,
        },
      };
    } catch (error) {
      logger.warn("startChat.attachment-materialize-failed", {
        url,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const slots = new Array<MaterializedImageAttachment | null>(list.length).fill(null);
  let cursor = 0;
  const workerCount = Math.min(IMAGE_MATERIALIZE_CONCURRENCY, list.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < list.length) {
        const index = cursor++;
        slots[index] = await processOne(index, list[index]!);
      }
    }),
  );

  const materialized: MaterializedImageAttachment[] = [];
  for (const item of slots) {
    if (item) materialized.push(item);
  }
  return materialized;
};

export const MAX_FILE_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const materializeFileAttachments = async (args: {
  attachments?: RuntimeAttachmentRef[];
  stellaDataDirPath: string;
  conversationId: string;
  includeImages?: boolean;
}): Promise<RuntimeAttachmentRef[]> => {
  const files: RuntimeAttachmentRef[] = [];
  let dirReady: string | null = null;
  const ensureDir = async (): Promise<string> => {
    if (dirReady) return dirReady;
    const dir = path.join(
      args.stellaDataDirPath,
      "cache",
      "chat-attachments",
      args.conversationId.replace(/[^a-zA-Z0-9_-]/g, "-"),
    );
    await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 });
    dirReady = dir;
    return dir;
  };

  for (const attachment of args.attachments ?? []) {
    const url = asTrimmedString(attachment.url);
    const mimeType = normalizeAttachmentMimeType(attachment.mimeType);
    const isImage =
      attachment.kind === "image" ||
      (attachment.kind !== "file" && Boolean(mimeType) && mimeType.startsWith("image/"));
    if (!url) continue;
    if (isImage && !args.includeImages) continue;
    if (!isImage && attachment.kind !== "file" && !mimeType) continue;
    const name = attachment.name || "attachment";
    try {
      let sourcePath: string;
      let size: number;
      if (isLocalFileAttachmentUrl(url)) {
        sourcePath = FILE_URL_RE.test(url) ? fileURLToPath(url) : url;
        const stat = await fsPromises.stat(sourcePath);
        if (!stat.isFile()) throw new Error("Attachment is not a regular file");
        size = stat.size;
      } else {
        const parsedDataUrl = parseBase64DataUrl(url);
        if (parsedDataUrl) {
          if (parsedDataUrl.base64Length > Math.ceil(MAX_FILE_ATTACHMENT_BYTES / 3) * 4) {
            throw new Error("Attachment exceeds 50 MiB");
          }
          const data = Buffer.from(url.slice(parsedDataUrl.base64Start), "base64");
          size = data.byteLength;
          if (size > MAX_FILE_ATTACHMENT_BYTES) throw new Error("Attachment exceeds 50 MiB");
          const dir = await ensureDir();
          const safeName = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, "-").slice(-120) || "attachment";
          sourcePath = path.join(dir, `${randomUUID()}-${safeName}`);
          await fsPromises.writeFile(sourcePath, data, { flag: "wx", mode: 0o600 });
        } else if (HTTP_URL_RE.test(url)) {
          const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
          if (!response.ok || !response.body) throw new Error(`Attachment download failed (${response.status})`);
          const declaredLength = Number(response.headers.get("content-length"));
          if (Number.isFinite(declaredLength) && declaredLength > MAX_FILE_ATTACHMENT_BYTES) {
            await response.body.cancel().catch(() => {});
            throw new Error("Attachment exceeds 50 MiB");
          }
          const dir = await ensureDir();
          const safeName = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, "-").slice(-120) || "attachment";
          sourcePath = path.join(dir, `${randomUUID()}-${safeName}`);
          const tempPath = path.join(dir, `.${randomUUID()}.part`);
          const reader = response.body.getReader();
          const handle = await fsPromises.open(tempPath, "wx", 0o600);
          let bytes = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              bytes += value.byteLength;
              if (bytes > MAX_FILE_ATTACHMENT_BYTES) throw new Error("Attachment exceeds 50 MiB");
              await handle.write(value);
            }
            await handle.close();
            await fsPromises.rename(tempPath, sourcePath);
          } catch (error) {
            await reader.cancel().catch(() => {});
            await handle.close().catch(() => {});
            await fsPromises.rm(tempPath, { force: true }).catch(() => {});
            throw error;
          } finally {
            reader.releaseLock();
          }
          size = bytes;
        } else {
          throw new Error("Unsupported attachment location");
        }
      }
      files.push({
        ...attachment,
        url: sourcePath,
        sourcePath,
        size,
        kind: isImage ? "image" : "file",
      });
    } catch (error) {
      throw new Error(`Unable to prepare attachment ${JSON.stringify(name)}: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  return files;
};
