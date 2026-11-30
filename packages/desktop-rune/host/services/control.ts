// A loopback control port for scripted checks of a running host (the Rune counterpart of the
// verify harness's CDP Runtime.evaluate): POST /eval runs an async function body with `api`
// (the main window's desktop API), `windows`, `platform` (also as `electron`), `main` and `events`
// (the service→UI events, main/api/events.ts) in scope and returns its JSON result.

import { mainContext } from "./main-context";
import { hostWindows } from "../platform/browser-window";
import * as platform from "../platform/index.ts";
import type { DesktopApi } from "./desktop-api";
import * as events from "../../main/api/events.ts";

export type ControlContext = { api: DesktopApi; port?: number; extra?: Record<string, unknown> };

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<unknown>;

/** Answers the control routes; null for any other path. */
export async function handleControl(req: Request, context: ControlContext): Promise<Response | null> {
  const url = new URL(req.url);
  if (url.pathname === "/health") return Response.json({ ok: true, pid: process.pid });
  if (url.pathname === "/memory") {
    const m = process.memoryUsage();
    return Response.json({ rss_mb: m.rss / 1048576, heap_used_mb: m.heapUsed / 1048576, heap_total_mb: m.heapTotal / 1048576, external_mb: m.external / 1048576 });
  }
  if (url.pathname === "/windows") return Response.json(hostWindows.snapshot());
  if (url.pathname === "/eval" && req.method === "POST") {
    const body = await req.text();
    try {
      // `electron` names the platform too: scripts that drive builds from before the platform was
      // renamed (session.ts, perf.ts, CI probes) use that name, and it works on every version.
      const fn = new AsyncFunction("api", "windows", "platform", "extra", "main", "electron", "events", body);
      const value = await fn(context.api, hostWindows, platform, (context.extra ??= {}), mainContext(), platform, events);
      return Response.json({ ok: true, value: value ?? null });
    } catch (error) {
      return Response.json({ ok: false, error: error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error) }, { status: 500 });
    }
  }
  return null;
}

export function startControlServer(context: ControlContext) {
  if (!context.port) return null;
  const server = Bun.serve({
    port: context.port,
    hostname: "127.0.0.1",
    idleTimeout: 255,
    async fetch(req) {
      return (await handleControl(req, context)) ?? new Response("not found", { status: 404 });
    },
  });
  console.error(`[host] control on 127.0.0.1:${server.port}`);
  return server;
}
