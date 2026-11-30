// `window.desktop` for a window's React tree: the desktop services' API modules (main/api), bound
// to that window. Calls run the services' own methods in this process; what crosses is a
// structured clone each way, as it would between processes.

import { ApiMethod, type Caller, type UiFacing } from "../../main/api/define.ts";
import type { DesktopServices } from "../../main/api/index.ts";
import { clone } from "../platform/clone";
import { BrowserWindow, hostWindows } from "../platform/browser-window";
import type { WebContents } from "../platform/web-contents";

export type DesktopApi = UiFacing<DesktopServices> & {
  platform: NodeJS.Platform;
  files: { getPathForFile(file: File): string };
};

let services: DesktopServices | null = null;
const apis = new WeakMap<WebContents, DesktopApi>();

/** The services' API, once main has created them (main/bootstrap/ipc.js). */
export function installDesktopServices(installed: DesktopServices) {
  if (services) throw new Error("The desktop services are already installed.");
  services = installed;
}

const toUiError = (error: unknown): Error => {
  if (error instanceof Error) {
    const copy = new Error(error.message);
    copy.name = error.name;
    const code = (error as { code?: unknown }).code;
    if (code !== undefined) (copy as { code?: unknown }).code = code;
    return copy;
  }
  return new Error(String(error));
};

const cloneArgs = (args: unknown[]) => args.map(clone);

function bind(method: unknown, caller: Caller): unknown {
  if (typeof method === "function") {
    const fn = method as (...args: unknown[]) => unknown;
    return (...args: unknown[]) => invoke(() => fn(...cloneArgs(args)));
  }
  if (method instanceof ApiMethod) {
    const fn = method.fn;
    const run = method.withCaller
      ? (args: unknown[]) => fn!(caller, ...cloneArgs(args))
      : (args: unknown[]) => fn!(...cloneArgs(args));
    switch (method.kind) {
      case "invoke":
        return (...args: unknown[]) => invoke(() => run(args));
      case "send":
        return (...args: unknown[]) => { run(args); };
      case "sync":
        return (...args: unknown[]) => clone(run(args));
      case "event": {
        const event = method.event!;
        return (listener: (...payload: unknown[]) => void) => caller.sender.uiEvents.on(event, listener);
      }
    }
  }
  const namespace: Record<string, unknown> = {};
  for (const [name, member] of Object.entries(method as Record<string, unknown>)) namespace[name] = bind(member, caller);
  return namespace;
}

async function invoke(run: () => unknown): Promise<unknown> {
  try {
    return clone(await run());
  } catch (error) {
    throw toUiError(error);
  }
}

export function desktopApiFor(contents: WebContents): DesktopApi {
  let api = apis.get(contents);
  if (!api) {
    if (!services) throw new Error("The desktop services aren't installed yet.");
    api = {
      ...(bind(services, { sender: contents }) as UiFacing<DesktopServices>),
      platform: process.platform,
      files: { getPathForFile: (file: File) => (file as { path?: string }).path ?? "" },
    };
    apis.set(contents, api);
  }
  return api;
}

export function uiStateSnapshot(contents: WebContents): Record<string, string> {
  try {
    return desktopApiFor(contents).uiState.snapshot();
  } catch {
    return {};
  }
}

const isAppWindow = (w: BrowserWindow, mode: string) => {
  const s = w.snapshot();
  return s.kind === "app" && s.mode === mode;
};

/** Resolves with the first Stella app window main creates (the "full" shell by default). */
export function firstAppWindow(mode = "full", timeoutMs = 60_000): Promise<BrowserWindow> {
  return new Promise((resolve, reject) => {
    const find = () => BrowserWindow.getAllWindows().find((w) => isAppWindow(w, mode));
    const existing = find();
    if (existing) return resolve(existing);
    const timer = setTimeout(() => { off(); reject(new Error(`No ${mode} window after ${timeoutMs} ms`)); }, timeoutMs);
    const off = hostWindows.subscribe(() => {
      const w = find();
      if (!w) return;
      clearTimeout(timer);
      off();
      resolve(w);
    });
  });
}
