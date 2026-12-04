/// <reference path="./natives.d.ts" />
// Carries the phone's diagnostics off it, into the signed-in user's own Drive, once that user turns
// on Share diagnostics (Account): the reports Diagnostics.swift / Diagnostics.kt keep in
// `Documents/diagnostics/<owner>/` (crashes, runs that ended on screen or never showed their UI,
// MetricKit's crash/hang reports and daily metrics on iOS; Android's exit records, with no log)
// go to `Diagnostics/Stella Rune/reports/` and are deleted here once saved. The lag recorder's log (lag-report.ts) goes up the same way.
// Files stream from disk natively (`__fetchFile`), so the JS thread never reads them.
//
// Every report belongs to the account and server that were signed in when it was made (`owner`, a
// hash of both): the natives file it under that owner, and only that owner's files are sent, while
// that same account is signed in here. Nothing of one account reaches another's Drive, and what an
// owner never shares is deleted on the phone after a week.
import { backendClient } from "@/platform/backend/backend-client";
import { getAuthSessionSnapshot, subscribeAuthSession } from "@/global/auth/services/auth-session";
import { putSignedUpload } from "@stella/contracts/request-deadline";
import { onEngineEvent } from "../../desktop-rune/host/bridge";
import { launchServer } from "./servers";

const INSTALL_KEY = "stella.lag.install";
const CHECK_MS = 120_000;
const FIRST_CHECK_MS = 8_000;

type FetchFile = (
  url: string,
  init: { method: string; headers?: Record<string, string> },
  path: string,
) => Promise<Response> | null;

/** This install's id (the lag log's file name has it too). */
export function installId(): string {
  const N = __native;
  let install = N.storageGet(INSTALL_KEY);
  if (!install) {
    install = [...N.random(4)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    N.storageSet(INSTALL_KEY, install);
  }
  return install;
}

/**
 * A file on the phone to the user's Drive at `drivePath`; streams from disk where the natives can.
 * With `owner`, only while that account is the one signed in: checked before each step, so a
 * sign-out or switch part-way never lands the file in the next account's Drive.
 */
export async function uploadFileToDrive(
  path: string,
  drivePath: string,
  contentType: string,
  source: string,
  label: string,
  owner?: string,
  requireConsent = false,
): Promise<{ path: string; bytes: number }> {
  const N = __native;
  const stillAllowed = () => {
    if (owner !== undefined) {
      if (diagnosticsOwner() !== owner) throw new Error("the account changed");
      if (requireConsent && !diagnosticsSharing.get(owner)) throw new Error("diagnostics sharing disabled");
    }
  };
  stillAllowed();
  const fetchFile = (globalThis as { __fetchFile?: FetchFile }).__fetchFile;
  const size = N.fileSize?.(path) ?? -1;
  let body: Uint8Array | null = null;
  if (size < 0 || !fetchFile) {
    body = N.readFile(path);
    if (!body) throw new Error(`${path} isn't there`);
  }
  const bytes = body ? body.byteLength : size;
  stillAllowed();
  const prepared = await backendClient.call("drive.prepareUpload", {
    path: drivePath,
    sizeBytes: bytes,
    contentType,
  });
  stillAllowed();
  const response = body
    ? await putSignedUpload({
        url: prepared.uploadUrl,
        contentType: prepared.contentType,
        body,
        label,
      })
    : await fetchFile!(
        prepared.uploadUrl,
        { method: "PUT", headers: { "Content-Type": prepared.contentType } },
        path,
      )!;
  if (!response.ok) throw new Error(`upload failed (${response.status})`);
  stillAllowed();
  await backendClient.call("drive.finalizeUpload", {
    path: prepared.path,
    uploadId: prepared.uploadId,
    contentType: prepared.contentType,
    source,
  });
  return { path: prepared.path, bytes };
}

const contentTypeOf = (name: string) =>
  name.endsWith(".json") ? "application/json" : "text/plain";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

let cachedOwnerKey: string | null = null;
let cachedOwnerTag: string | null = null;

/**
 * Who diagnostics made now belong to: a tag of this server and its signed-in account (32 hex
 * digits), null when signed out, undefined while the session is still loading.
 */
export function diagnosticsOwner(): string | null | undefined {
  const session = getAuthSessionSnapshot();
  if (session.status === "unknown") return undefined;
  const user = (session.data as { user?: { id?: unknown; isAnonymous?: boolean | null } } | null)?.user;
  if (typeof user?.id !== "string" || !user.id || user.isAnonymous === true) return null;
  const key = `stella-diagnostics\n${launchServer.id}\n${user.id}`;
  if (key === cachedOwnerKey && cachedOwnerTag) return cachedOwnerTag;
  const digest = __native.digest("SHA-256", new TextEncoder().encode(key));
  cachedOwnerKey = key;
  cachedOwnerTag = hex(digest.subarray(0, 16));
  return cachedOwnerTag;
}

const SHARE_KEY = "stella.diag.share.";
const shareListeners = new Set<() => void>();

/** Share diagnostics, per account: off until the account turns it on. Null when this phone keeps none. */
export const diagnosticsSharing = {
  available: (): boolean => Boolean(__native.listFiles),
  get(owner: string | null | undefined = diagnosticsOwner()): boolean {
    return Boolean(owner) && __native.storageGet(`${SHARE_KEY}${owner}`) === "1";
  },
  set(on: boolean): void {
    const owner = diagnosticsOwner();
    if (!owner) return;
    if (on) __native.storageSet(`${SHARE_KEY}${owner}`, "1");
    else __native.storageRemove(`${SHARE_KEY}${owner}`);
    for (const listener of shareListeners) listener();
  },
  subscribe(listener: () => void): () => void {
    shareListeners.add(listener);
    const off = subscribeAuthSession(listener);
    return () => {
      shareListeners.delete(listener);
      off();
    };
  },
};

/** Before the app moves to another server: nobody owns what the phone records until that server's session is known. */
export function forgetDiagnosticsOwner(): void {
  if (__native.listFiles) __native.post(JSON.stringify({ cmd: "diag.owner", owner: null }));
}

/** An error's code frames (`at fn (app.js:1:2)`), never its message, which can hold data. */
export function errorFrames(e: unknown): string[] | undefined {
  const stack = e instanceof Error ? e.stack : undefined;
  if (!stack) return undefined;
  const frames = stack.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("at ")).slice(0, 40);
  return frames.length ? [e instanceof Error ? e.name : "Error", ...frames] : undefined;
}

/** Starts moving reports off the phone: silent when opted out or backgrounded, with bounded periodic + demand checks while opted in and visible. */
export function installDiagnostics(): {
  leaving(): void;
  snapshot(reason: string, error?: unknown): void;
} {
  const N = __native;
  const root = `${N.env.documents}/diagnostics`;
  if (!N.listFiles) return { leaving() {}, snapshot() {} };
  let visible = true;
  let busy = false;
  let rerun = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const syncPoll = () => {
    const owner = diagnosticsOwner();
    const wantsPoll = visible && Boolean(owner) && diagnosticsSharing.get(owner);
    if (wantsPoll) {
      if (pollTimer === null) pollTimer = setInterval(() => void send(), CHECK_MS);
    } else if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };
  const send = async () => {
    const owner = diagnosticsOwner();
    if (!owner || !diagnosticsSharing.get(owner)) {
      syncPoll();
      return;
    }
    if (busy) {
      rerun = true;
      return;
    }
    const dir = `${root}/${owner}`;
    const names = N.listFiles!(dir).filter((n) => !n.startsWith("."));
    if (!names.length) return;
    busy = true;
    try {
      const install = installId();
      for (const name of names) {
        // Signed out, switched, or sharing turned off mid-way: stop immediately before starting another file.
        if (diagnosticsOwner() !== owner || !diagnosticsSharing.get(owner)) break;
        const saved = await uploadFileToDrive(
          `${dir}/${name}`,
          `Diagnostics/Stella Rune/reports/${install}-${name}`,
          contentTypeOf(name),
          "stella-rune-diagnostics",
          "Saving a diagnostics report",
          owner,
          true,
        );
        N.removeFile(`${dir}/${name}`);
        console.info(
          `[diagnostics] report saved to Drive at ${saved.path} (${saved.bytes} bytes)`,
        );
      }
    } catch (e) {
      // Signed out, sharing revoked, offline or a full Drive: unacknowledged reports stay on the phone.
      console.info(
        `[diagnostics] reports not saved to Drive: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      busy = false;
      syncPoll();
      if (rerun) {
        rerun = false;
        void send();
      }
    }
  };
  // The natives file what they write under whoever is signed in; they hear of every change at once.
  let told: string | null | undefined;
  const tell = () => {
    const owner = diagnosticsOwner();
    if (owner === undefined || owner === told) return;
    told = owner;
    N.post(JSON.stringify({ cmd: "diag.owner", owner }));
    syncPoll();
    if (visible && owner && diagnosticsSharing.get(owner)) void send();
  };
  tell();
  subscribeAuthSession(tell);
  onEngineEvent("app.visible", ({ visible: next }) => {
    visible = next;
    syncPoll();
    if (visible && diagnosticsSharing.get(diagnosticsOwner())) void send();
  });
  setTimeout(() => {
    syncPoll();
    if (visible && diagnosticsSharing.get(diagnosticsOwner())) void send();
  }, FIRST_CHECK_MS);
  shareListeners.add(() => {
    syncPoll();
    if (visible && diagnosticsSharing.get(diagnosticsOwner())) void send();
  });
  return {
    leaving() {
      if (diagnosticsSharing.get(diagnosticsOwner())) void send();
    },
    /** This run's log as a report (its UI failed), sent at once; Android's carries the error's frames instead of the log. */
    snapshot(reason: string, error?: unknown) {
      N.post(JSON.stringify({ cmd: "diag.snapshot", reason, frames: errorFrames(error) }));
      if (diagnosticsSharing.get(diagnosticsOwner())) {
        setTimeout(() => void send(), 1_500);
      }
    },
  };
}
