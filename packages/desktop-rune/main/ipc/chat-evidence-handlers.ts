import type { IpcMainEvent, IpcMainInvokeEvent } from "../../host/platform/index.ts";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  IPC_CHAT_EVIDENCE_CARDS,
  IPC_CHAT_EVIDENCE_DRIVE_CARDS,
} from "@stella/contracts/desktop/ipc-channels";
import type {
  DriveEvidenceSource,
  EvidenceCard,
  EvidenceCardSet,
} from "@stella/contracts/chat-evidence";
import { driveLinkPath, driveLinkTarget } from "@stella/contracts/cloud-world-paths";
import {
  LOCAL_OWNER_DIR,
  LOCAL_OWNER_ENDPOINT_FILE,
  parseLocalOwnerEndpoint,
} from "@stella/contracts/local-owner";
import { createChatEvidenceService } from "../services/chat-evidence-service.js";
import { handleIpc } from "./typed-ipc.js";
import type { PeerDeviceFiles } from "../services/peer-device-files.js";

const REQUEST_PATH_CAP = 40;

/**
 * Where this computer's own store answers on loopback, when no one is signed in: it serves this
 * computer's Drive and, over the device link, the Drives of computers paired to it.
 */
const localOwnerOrigin = (stellaDataDir: string | null): string | null => {
  if (!stellaDataDir) return null;
  try {
    const file = path.join(stellaDataDir, LOCAL_OWNER_DIR, LOCAL_OWNER_ENDPOINT_FILE);
    return parseLocalOwnerEndpoint(JSON.parse(readFileSync(file, "utf8")))?.baseUrl ?? null;
  } catch {
    return null;
  }
};

const driveSourcesFrom = (value: unknown, localOrigin: string | null): DriveEvidenceSource[] => {
  if (!Array.isArray(value)) return [];
  const sources: DriveEvidenceSource[] = [];
  for (const entry of value.slice(0, REQUEST_PATH_CAP)) {
    if (!entry || typeof entry !== "object") continue;
    const file = entry as Record<string, unknown>;
    if (typeof file.drivePath !== "string" || typeof file.url !== "string") continue;
    const drivePath = driveLinkPath(driveLinkTarget(file.drivePath));
    if (!drivePath) continue;
    let url: URL;
    try {
      url = new URL(file.url);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.origin !== localOrigin) continue;
    sources.push({
      drivePath,
      url: url.toString(),
      sizeBytes:
        typeof file.sizeBytes === "number" && Number.isFinite(file.sizeBytes)
          ? Math.max(0, file.sizeBytes)
          : 0,
      contentType: typeof file.contentType === "string" ? file.contentType : "",
      version:
        typeof file.version === "string" && file.version ? file.version : url.pathname,
    });
  }
  return sources;
};

export const registerChatEvidenceHandlers = (options: {
  getStellaDataDir: () => string | null;
  peerDeviceFiles?: PeerDeviceFiles;
  getActiveConversationId?: () => string | null;
  assertPrivilegedSender: (
    event: IpcMainEvent | IpcMainInvokeEvent,
    channel: string,
  ) => boolean;
}) => {
  const service = createChatEvidenceService({
    getStellaDataDir: options.getStellaDataDir,
    ...(options.peerDeviceFiles ? { peerDeviceFiles: options.peerDeviceFiles } : {}),
    ...(options.getActiveConversationId
      ? { getActiveConversationId: options.getActiveConversationId }
      : {}),
  });

  handleIpc(
    IPC_CHAT_EVIDENCE_CARDS,
    async (
      event,
      payload?: { filePaths?: unknown },
    ): Promise<EvidenceCardSet> => {
      if (!options.assertPrivilegedSender(event, IPC_CHAT_EVIDENCE_CARDS)) {
        throw new Error("Blocked untrusted chat evidence request.");
      }
      const requested = Array.isArray(payload?.filePaths)
        ? payload.filePaths
            .filter((value): value is string => typeof value === "string")
            .map((value) => value.trim())
            .filter((value) => value.length > 0)
            .slice(0, REQUEST_PATH_CAP)
        : [];
      if (requested.length === 0) return { cards: [], overflowCount: 0 };
      return await service.buildCardSet(requested);
    },
  );

  handleIpc(
    IPC_CHAT_EVIDENCE_DRIVE_CARDS,
    async (event, payload?: { files?: unknown }): Promise<EvidenceCard[]> => {
      if (!options.assertPrivilegedSender(event, IPC_CHAT_EVIDENCE_DRIVE_CARDS)) {
        throw new Error("Blocked untrusted chat evidence request.");
      }
      const files = driveSourcesFrom(payload?.files, localOwnerOrigin(options.getStellaDataDir()));
      return files.length === 0 ? [] : await service.buildDriveCards(files);
    },
  );

  return service;
};
