import { Effect } from "effect";
import { DurableObject } from "cloudflare:workers";
import {
  APP_SOURCE_RELEASES_PATH,
  type AppSourceReleaseFrame,
} from "@stella/contracts/backend/app-source";
import { LEGACY_UPSTREAM_BRANCH, RUNE_UPSTREAM_BRANCH } from "@stella/contracts/app-source-channel";
import { SOCKET_KEEPALIVE_PING, SOCKET_KEEPALIVE_PONG } from "@stella/contracts/backend/protocol";
import type { Env } from "./build-session/shared/env.js";
import { errorMessage, log } from "./build-session/shared/keys.js";

const UPSTREAM_REPO = "upstream";
const OBJECT_NAME = "upstream";
const RECORD_KEY = "published";
const MIN_CHECK_INTERVAL_MS = 2_000;
const STALE_RECORD_MS = 10 * 60_000;

type Versions = { main: string | null; rune: string | null };
// `version` is main's tip; `versions` (from the channel split on) has each branch's. A record written
// before the split has no `versions`.
type PublishedRecord = { version: string | null; versions?: Versions; checkedAt: number };

const versionsOf = (record: PublishedRecord): Versions =>
  record.versions ?? { main: record.version, rune: null };

const frame = (record: PublishedRecord) => {
  const versions = versionsOf(record);
  return JSON.stringify({ t: "published", version: versions.main, versions } satisfies AppSourceReleaseFrame);
};

export class AppReleaseChannel extends DurableObject<Env> {
  private checking: { promise: Promise<PublishedRecord>; read: { at: number | null } } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(SOCKET_KEEPALIVE_PING, SOCKET_KEEPALIVE_PONG),
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      return this.acceptDesktop();
    }
    if (request.method === "POST") {
      const record = await this.check(Date.now());
      return Response.json({ version: record.version, versions: versionsOf(record) }, { headers: { "cache-control": "no-store" } });
    }
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: { allow: "GET, POST" } });
  }

  private async acceptDesktop(): Promise<Response> {
    let record = this.record();
    if (!record) record = await this.check().catch(() => null);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    if (record) server.send(frame(record));
    if (record && Date.now() - record.checkedAt > STALE_RECORD_MS) {
      this.ctx.waitUntil(this.check().catch(() => {}));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  private record(): PublishedRecord | null {
    return this.ctx.storage.kv.get<PublishedRecord>(RECORD_KEY) ?? null;
  }

  private check(notBefore?: number): Promise<PublishedRecord> {
    const running = this.checking;
    if (running) {
      const { at } = running.read;
      const fresh = notBefore === undefined || at === null || at > notBefore;
      return fresh
        ? running.promise
        : running.promise.catch(() => null).then(() => this.check(notBefore));
    }
    const read: { at: number | null } = { at: null };
    const promise = (async () => {
      const previous = this.record();
      const wait = previous ? previous.checkedAt + MIN_CHECK_INTERVAL_MS - Date.now() : 0;
      if (wait > 0) await Effect.runPromise(Effect.sleep(wait));
      read.at = Date.now();
      let versions: Versions;
      try {
        versions = await this.readUpstream();
      } catch (error) {
        log("error", "app_source_release_check_failed", { message: errorMessage(error) });
        throw error;
      }
      const version = versions.main;
      const next: PublishedRecord = { version, versions, checkedAt: Date.now() };
      this.ctx.storage.kv.put(RECORD_KEY, next);
      const before = previous ? versionsOf(previous) : { main: null, rune: null };
      if (versions.main !== before.main || versions.rune !== before.rune) {
        const sockets = this.ctx.getWebSockets();
        let sent = 0;
        for (const socket of sockets) {
          if (socket.readyState !== WebSocket.OPEN) continue;
          try {
            socket.send(frame(next));
            sent += 1;
          } catch {
          }
        }
        log("info", "app_source_release_published", {
          version,
          previous: previous?.version ?? null,
          sockets: sent,
        });
      }
      return next;
    })().finally(() => {
      if (this.checking?.promise === promise) this.checking = null;
    });
    this.checking = { promise, read };
    return promise;
  }

  private async readUpstream(): Promise<Versions> {
    let repo: ArtifactsRepo;
    try {
      repo = await this.env.ARTIFACTS.get(UPSTREAM_REPO);
    } catch (error) {
      if (error instanceof Error && (error as { code?: unknown }).code === "NOT_FOUND") return { main: null, rune: null };
      throw error;
    }
    const tipOf = async (ref: string) => {
      try {
        const [tip] = await repo.log({ ref, limit: 1 });
        return tip?.hash ?? null;
      } catch (error) {
        // A branch not published yet (rune before the channel split).
        const code = (error as { code?: unknown }).code;
        if (code === "NOT_FOUND" || /not found|unknown ref|no such|does not exist/i.test(errorMessage(error))) return null;
        throw error;
      }
    };
    try {
      const [main, rune] = await Promise.all([tipOf(LEGACY_UPSTREAM_BRANCH), tipOf(RUNE_UPSTREAM_BRANCH)]);
      return { main, rune };
    } finally {
      (repo as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.();
    }
  }

  webSocketMessage(): void {
    // Desktops only send keepalives, which the platform answers.
  }

  webSocketClose(socket: WebSocket, code: number): void {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, "closed");
    } catch {
    }
  }

  webSocketError(socket: WebSocket): void {
    try {
      socket.close(1011, "error");
    } catch {
    }
  }
}

export const handleAppSourceReleases = async (
  request: Request,
  env: Env,
): Promise<Response | null> => {
  const url = new URL(request.url);
  if (url.pathname !== APP_SOURCE_RELEASES_PATH) return null;
  const isSocket = request.headers.get("upgrade")?.toLowerCase() === "websocket";
  if (!(isSocket && request.method === "GET") && request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: { allow: "GET, POST" } });
  }
  const channel = env.APP_RELEASES.get(env.APP_RELEASES.idFromName(OBJECT_NAME));
  try {
    return await channel.fetch(request);
  } catch (error) {
    log("error", "app_source_releases_failed", { message: errorMessage(error) });
    return Response.json(
      { error: "Stella's release channel is not available right now.", retryable: true },
      { status: 503, headers: { "retry-after": "30" } },
    );
  }
};
