import {
  fetchWithInactivity,
  putSignedUpload,
  REQUEST_BUDGET_MS,
} from "@stella/contracts/request-deadline";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, openAsBlob, promises as fs } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import { AGENT_IDS } from "@stella/contracts/agent-runtime";
import { BackendClient } from "@stella/contracts/backend/client";
import { driveLinkTarget } from "@stella/contracts/cloud-world-paths";
import { contentTypeFor } from "../../device-files/linked-file-publisher.js";
import type { ToolContext, ToolDefinition, ToolResult } from "../types.js";

export type DriveTransferToolOptions = {
  getCloudBackendAuth?: () => { baseUrl: string; authToken: string } | null;
};

const MAX_TRANSFER_BYTES = 500 * 1024 * 1024;

const DRIVE_TRANSFER_AGENT_TYPES = [
  AGENT_IDS.ORCHESTRATOR,
  AGENT_IDS.GENERAL,
] as const;

const DRIVE_TRANSFER_SEARCH_TERMS = [
  "drive",
  "stella drive",
  "upload",
  "download",
  "transfer",
  "send file",
  "move file",
  "copy file",
  "share file",
  "other device",
  "another computer",
  "mac",
  "laptop",
  "cross-device",
  "sha256",
] as const;

const failure = (message: string): ToolResult => ({ error: message });

const SHA256_PATTERN = /^[a-f0-9]{64}$/;

const expandHome = (value: string): string =>
  value === "~" || value.startsWith("~/")
    ? path.join(homedir(), value.slice(1))
    : value;

const resolveLocalPath = (
  value: string,
  context: ToolContext,
): string => {
  const expanded = expandHome(value.trim());
  return path.isAbsolute(expanded)
    ? path.normalize(expanded)
    : path.resolve(context.workingDirectory ?? homedir(), expanded);
};

const transferDate = (): string => new Date().toISOString().slice(0, 10);

const defaultDrivePath = (fileName: string): string =>
  `transfers/${transferDate()}/${fileName.replace(/[\u0000-\u001f\u007f/\\]/g, "-")}`;

const exists = async (target: string): Promise<boolean> =>
  fs.stat(target).then(
    () => true,
    () => false,
  );

const LINK_UNSUPPORTED = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK"]);

type Publication = "published" | "exists" | "unsupported";

/**
 * Moves a finished, verified temporary file to destination only if nothing is
 * there, decided by the filesystem itself in one step: a hard link to the new
 * name fails when the name exists. A filesystem without hard links has no such
 * primitive Node can reach (an exclusive create would show a partial file at
 * the destination while it copies, and cleaning one up after a failed copy
 * would have to delete by name, which can remove a file that replaced it), so
 * there the destination is left untouched and "unsupported" comes back. The
 * temporary file stays for the caller unless it was published.
 */
const publishWithoutReplacing = async (temporary: string, destination: string): Promise<Publication> => {
  try {
    await fs.link(temporary, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return "exists";
    if (code && LINK_UNSUPPORTED.has(code)) return "unsupported";
    throw error;
  }
  await fs.rm(temporary, { force: true });
  return "published";
};

const stageAndHashLocalFile = async (
  filePath: string,
  stageDir: string,
  maxBytes: number,
): Promise<{ stagingPath: string; sha256: string; sizeBytes: number }> => {
  await fs.mkdir(stageDir, { recursive: true, mode: 0o700 });
  const stagingPath = path.join(stageDir, `.${randomUUID()}.stage`);
  const hash = createHash("sha256");
  let sizeBytes = 0;
  try {
    await pipeline(
      createReadStream(filePath, { highWaterMark: 256 * 1024 }),
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          sizeBytes += chunk.byteLength;
          if (sizeBytes > maxBytes) {
            callback(
              new Error(
                `${filePath} exceeded the ${maxBytes}-byte limit while reading.`,
              ),
            );
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      }),
      createWriteStream(stagingPath, { flags: "wx", mode: 0o600 }),
    );
    const stagedStat = await fs.stat(stagingPath);
    if (!stagedStat.isFile() || stagedStat.size !== sizeBytes) {
      throw new Error(
        `Failed to stage ${filePath} cleanly (expected ${sizeBytes} bytes, staged ${stagedStat.size}).`,
      );
    }
    await fs.chmod(stagingPath, 0o400).catch(() => undefined);
    return { stagingPath, sha256: hash.digest("hex"), sizeBytes };
  } catch (error) {
    await fs.chmod(stagingPath, 0o600).catch(() => undefined);
    await fs.rm(stagingPath, { force: true }).catch(() => undefined);
    throw error;
  }
};

const cleanupStagingFile = async (stagingPath: string | null): Promise<void> => {
  if (!stagingPath) return;
  await fs.chmod(stagingPath, 0o600).catch(() => undefined);
  await fs.rm(stagingPath, { force: true }).catch(() => undefined);
};

const fileUploadBody = async (
  filePath: string,
  sizeBytes: number,
  contentType: string,
): Promise<Uint8Array | Blob> => {
  if (sizeBytes === 0) return Buffer.alloc(0);
  const bunRuntime = (
    globalThis as { Bun?: { file: (p: string, opts?: { type?: string }) => Blob } }
  ).Bun;
  if (bunRuntime && typeof bunRuntime.file === "function") {
    return bunRuntime.file(filePath, { type: contentType });
  }
  return await openAsBlob(filePath, { type: contentType });
};

const withClient = async (
  options: DriveTransferToolOptions,
  run: (client: BackendClient) => Promise<ToolResult>,
): Promise<ToolResult> => {
  const auth = options.getCloudBackendAuth?.();
  if (!auth) {
    return failure(
      "The user's Stella Drive is unavailable: this device is not signed in to Stella Cloud.",
    );
  }
  const client = new BackendClient({
    baseUrl: auth.baseUrl,
    getToken: async () =>
      options.getCloudBackendAuth?.()?.authToken ?? auth.authToken,
  });
  try {
    return await run(client);
  } catch (error) {
    return failure(
      `The user's drive refused that request: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  } finally {
    client.dispose();
  }
};

export const createDriveTransferTools = (
  options: DriveTransferToolOptions,
): ToolDefinition[] => [
  {
    name: "drive_upload",
    replay: "safe",
    agentTypes: DRIVE_TRANSFER_AGENT_TYPES,
    demoted: { searchTerms: DRIVE_TRANSFER_SEARCH_TERMS },
    description:
      "Upload a file from this computer into the user's own Stella Drive, which every device signed in to their account can read. Use it to move a file to another of the user's devices: upload here, then on the other device call drive_download with the returned drivePath and sha256. Returns drivePath, sizeBytes, sha256 and a drive link to give the user. Overwrites a drive file at the same drivePath.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Local file to upload. Absolute, or relative to the working directory; `~` expands.",
        },
        drivePath: {
          type: "string",
          description:
            "Where to put it in the drive, relative to the drive root (`transfers/report.pdf`). Defaults to `transfers/<date>/<file name>`.",
        },
      },
      required: ["path"],
    },
    execute: async (args, context) => {
      const input = (args ?? {}) as { path?: unknown; drivePath?: unknown };
      if (typeof input.path !== "string" || !input.path.trim()) {
        return failure("drive_upload requires the local file's path.");
      }
      const localPath = resolveLocalPath(input.path, context);
      const stat = await fs.stat(localPath).catch(() => null);
      if (!stat?.isFile()) {
        return failure(`${localPath} is not a file on this computer.`);
      }
      if (stat.size > MAX_TRANSFER_BYTES) {
        return failure(
          `${localPath} is ${stat.size} bytes, over the ${MAX_TRANSFER_BYTES}-byte limit for one drive transfer.`,
        );
      }
      const drivePath =
        typeof input.drivePath === "string" && input.drivePath.trim()
          ? input.drivePath.trim().replace(/^\/+/, "")
          : defaultDrivePath(path.basename(localPath));
      const contentType = contentTypeFor(localPath);
      const stageDir = context.stellaDataDir
        ? path.join(context.stellaDataDir, "cache", "drive-upload-stage")
        : path.join(tmpdir(), "stella-drive-upload-stage");
      return withClient(options, async (client) => {
        let stagingPath: string | null = null;
        try {
          // Stream and hash the source file once into a private read-only staging
          // snapshot while preparing the upload, so the PUT always transmits the
          // exact bytes that were hashed even if the source path changes concurrently.
          const [staged, prepared] = await Promise.all([
            stageAndHashLocalFile(localPath, stageDir, MAX_TRANSFER_BYTES),
            client.call("drive.prepareUpload", {
              path: drivePath,
              sizeBytes: stat.size,
              contentType,
            }),
          ]);
          stagingPath = staged.stagingPath;
          if (staged.sizeBytes !== stat.size) {
            return failure(
              `${localPath} changed size while preparing the upload (expected ${stat.size} bytes, read ${staged.sizeBytes}). Retry once it stops changing.`,
            );
          }
          const sha256 = staged.sha256;
          const body = await fileUploadBody(
            staged.stagingPath,
            staged.sizeBytes,
            prepared.contentType,
          );
          const response = await putSignedUpload({
            url: prepared.uploadUrl,
            contentType: prepared.contentType,
            body,
            label: `Uploading ${drivePath}`,
          });
          if (!response.ok) {
            return failure(`Uploading ${drivePath} failed (${response.status}).`);
          }
          const record = await client.call("drive.finalizeUpload", {
            path: prepared.path,
            uploadId: prepared.uploadId,
            contentType: prepared.contentType,
            source: "agent",
          });
          if (record.keptExisting) {
            return failure(
              `${record.path} was added to the drive by something else while this upload was on its way, so that file was kept and this one wasn't saved. Upload again to replace it, or choose another drivePath.`,
            );
          }
          if (record.sizeBytes !== staged.sizeBytes) {
            return failure(
              `The drive recorded ${record.sizeBytes} bytes for ${record.path}, but ${staged.sizeBytes} were sent.`,
            );
          }
          const details = {
            drivePath: record.path,
            name: record.name,
            sourcePath: localPath,
            sizeBytes: record.sizeBytes,
            sha256,
            contentType: record.contentType,
          };
          return {
            result: `Uploaded ${localPath} to drivePath ${record.path} (${record.sizeBytes} bytes, sha256 ${sha256}); link [${record.name}](<${driveLinkTarget(record.path)}>).`,
            details,
          };
        } finally {
          await cleanupStagingFile(stagingPath);
        }
      });
    },
  },
  {
    name: "drive_download",
    replay: "safe",
    agentTypes: DRIVE_TRANSFER_AGENT_TYPES,
    demoted: { searchTerms: DRIVE_TRANSFER_SEARCH_TERMS },
    description:
      "Download a file from the user's own Stella Drive to a path on this computer, for example one uploaded with drive_upload on another of their devices. Checks the size against the drive's record and, when sha256 is given, the hash; a mismatch leaves nothing behind. Returns the local path, sizeBytes and sha256.",
    parameters: {
      type: "object",
      properties: {
        drivePath: {
          type: "string",
          description: "The file's drive path, as drive_upload returned it.",
        },
        path: {
          type: "string",
          description:
            "Local destination: a file path, or an existing directory to put it in. Defaults to ~/Downloads/<file name>.",
        },
        sha256: {
          type: "string",
          description: "Expected sha256 (hex) from drive_upload. Strongly recommended.",
        },
        overwrite: {
          type: "boolean",
          description: "Replace an existing local file. Default false.",
        },
      },
      required: ["drivePath"],
    },
    execute: async (args, context) => {
      const input = (args ?? {}) as {
        drivePath?: unknown;
        path?: unknown;
        sha256?: unknown;
        overwrite?: unknown;
      };
      const drivePath =
        typeof input.drivePath === "string"
          ? input.drivePath.trim().replace(/^\/+/, "")
          : "";
      if (!drivePath) {
        return failure("drive_download requires the file's drivePath.");
      }
      const expected =
        typeof input.sha256 === "string" && input.sha256.trim()
          ? input.sha256.trim().toLowerCase()
          : null;
      if (expected && !SHA256_PATTERN.test(expected)) {
        return failure("sha256 must be 64 hex characters.");
      }
      const overwrite = input.overwrite === true;
      return withClient(options, async (client) => {
        const file = await client.call("drive.fileUrl", { path: drivePath });
        if (file.sizeBytes > MAX_TRANSFER_BYTES) {
          return failure(
            `${file.path} is ${file.sizeBytes} bytes, over the ${MAX_TRANSFER_BYTES}-byte limit for one drive transfer.`,
          );
        }
        const requested =
          typeof input.path === "string" && input.path.trim()
            ? resolveLocalPath(input.path, context)
            : path.join(homedir(), "Downloads");
        const requestedStat = await fs.stat(requested).catch(() => null);
        const destination = requestedStat?.isDirectory()
          ? path.join(requested, path.basename(file.name) || "download")
          : requested;
        if (!overwrite && (await exists(destination))) {
          return failure(
            `${destination} already exists. Pass overwrite: true to replace it, or choose another path.`,
          );
        }
        await fs.mkdir(path.dirname(destination), { recursive: true });
        const response = await fetchWithInactivity(
          fetch,
          file.url,
          {},
          { label: `Downloading ${file.path}`, idleMs: REQUEST_BUDGET_MS.transferIdle },
        );
        if (!response.ok || !response.body) {
          return failure(
            `Downloading ${file.path} from the drive failed (${response.status}).`,
          );
        }
        const hash = createHash("sha256");
        let sizeBytes = 0;
        const temporary = path.join(
          path.dirname(destination),
          `.${path.basename(destination)}.${randomUUID()}.part`,
        );
        try {
          await pipeline(
            Readable.fromWeb(response.body as unknown as WebReadableStream),
            new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                sizeBytes += chunk.byteLength;
                if (sizeBytes > MAX_TRANSFER_BYTES) {
                  callback(new Error("download exceeded the transfer limit"));
                  return;
                }
                hash.update(chunk);
                callback(null, chunk);
              },
            }),
            createWriteStream(temporary, { flags: "wx" }),
          );
          const sha256 = hash.digest("hex");
          if (sizeBytes !== file.sizeBytes) {
            throw new Error(
              `received ${sizeBytes} bytes but the drive records ${file.sizeBytes}`,
            );
          }
          if (expected && sha256 !== expected) {
            throw new Error(
              `sha256 mismatch: expected ${expected}, received ${sha256}`,
            );
          }
          if (overwrite) {
            await fs.rename(temporary, destination);
          } else {
            const published = await publishWithoutReplacing(temporary, destination);
            if (published !== "published") {
              await fs.rm(temporary, { force: true });
              return failure(
                published === "exists"
                  ? `${destination} appeared while ${file.path} was downloading, so it was left as it is. Pass overwrite: true to replace it, or choose another path.`
                  : `The disk holding ${path.dirname(destination)} can't add a file without risking replacing one that appears at the same moment, so nothing was written. Pass overwrite: true to replace any file there, or choose a folder on another disk.`,
              );
            }
          }
          return {
            result: `Downloaded ${file.path} to ${destination} (${sizeBytes} bytes, ${expected ? "sha256 verified" : `sha256 ${sha256}`}).`,
            details: {
              drivePath: file.path,
              filePath: destination,
              sizeBytes,
              sha256,
              contentType: file.contentType,
              verified: Boolean(expected),
            },
          };
        } catch (error) {
          await fs.rm(temporary, { force: true });
          return failure(
            `Downloading ${file.path} failed: ${
              error instanceof Error ? error.message : String(error)
            }. Nothing was written to ${destination}.`,
          );
        }
      });
    },
  },
];
