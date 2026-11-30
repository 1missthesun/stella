import { session, type IpcMainInvokeEvent } from "../../host/platform/index.ts";
import {
  IPC_APP_SOURCE_APPLY,
  IPC_APP_SOURCE_APPLY_REMOTE,
  IPC_APP_SOURCE_APPLY_UPSTREAM,
  IPC_APP_SOURCE_GET_STATE,
  IPC_APP_SOURCE_SKIP,
  IPC_APP_SOURCE_SET_AUTO_UPDATE,
  IPC_APP_SOURCE_UNDO,
} from "@stella/contracts/desktop/ipc-channels";
import type { AppSourceActionResult } from "@stella/contracts/desktop/app-source";
import type { AppSourceService } from "../services/app-source/app-source-service.js";
import {
  registerPrivilegedHandle,
  type PrivilegedIpcOptions,
} from "./privileged-ipc.js";

const unavailable: AppSourceActionResult = {
  ok: false,
  error: "Updates are not available here.",
  reason: "unavailable",
};

export const registerAppSourceHandlers = (
  options: PrivilegedIpcOptions & {
    getService: () => AppSourceService | null;
    appPartition: string;
  },
) => {
  const service = (event: IpcMainInvokeEvent) =>
    event.sender.session === session.fromPartition(options.appPartition)
      ? options.getService()
      : null;

  registerPrivilegedHandle(
    options,
    IPC_APP_SOURCE_GET_STATE,
    () => options.getService()?.getState() ?? null,
  );
  registerPrivilegedHandle(
    options,
    IPC_APP_SOURCE_APPLY,
    (event, name: unknown) =>
      typeof name === "string"
        ? (service(event)?.applyDraft(name) ?? unavailable)
        : unavailable,
  );
  registerPrivilegedHandle(
    options,
    IPC_APP_SOURCE_UNDO,
    (event, sha: unknown) =>
      typeof sha === "string"
        ? (service(event)?.undo(sha) ?? unavailable)
        : unavailable,
  );
  registerPrivilegedHandle(
    options,
    IPC_APP_SOURCE_APPLY_REMOTE,
    (event) => service(event)?.applyRemote() ?? unavailable,
  );
  registerPrivilegedHandle(
    options,
    IPC_APP_SOURCE_APPLY_UPSTREAM,
    (event, targets: unknown) =>
      targets === undefined ||
      targets === null ||
      (Array.isArray(targets) &&
        targets.length <= 64 &&
        targets.every((target) => typeof target === "string" && target.length > 0 && target.length <= 256))
        ? (service(event)?.applyUpstream((targets as string[] | null | undefined) ?? null) ?? unavailable)
        : unavailable,
  );
  registerPrivilegedHandle(
    options,
    IPC_APP_SOURCE_SKIP,
    (event, key: unknown) =>
      typeof key === "string"
        ? (service(event)?.skip(key) ?? unavailable)
        : unavailable,
  );
  registerPrivilegedHandle(
    options,
    IPC_APP_SOURCE_SET_AUTO_UPDATE,
    (event, on: unknown) =>
      typeof on === "boolean"
        ? (service(event)?.setAutoUpdate(on) ?? unavailable)
        : unavailable,
  );
};
