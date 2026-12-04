import type { AppSourceRemote } from "@stella/contracts/backend/app-source";
import { errorMessage, log } from "./build-session/shared/keys.js";

export const APP_SOURCE_BOOTSTRAP_PATH = "/api/app-source/bootstrap";

const UPSTREAM_REPO = "upstream";
const TOKEN_TTL_SECONDS = 60 * 60;
const CACHE_TTL_MS = 50 * 60_000;
const MIN_REMAINING_MS = 10 * 60_000;
const CACHE_NAME = "stella-app-source-bootstrap-v1";
const cacheKey = (host: string) => `https://app-source-bootstrap.internal/${host}/upstream`;

type UpstreamCacheState = {
  memo: AppSourceRemote | null;
  inflight: Promise<AppSourceRemote> | null;
};

// Scoped per Artifacts binding so isolates sharing code (or tests/env swaps) never cross-talk, while
// bootstrap requests and OwnerGate appSource.remotes/access calls share one cached read token.
const stateByArtifacts = new WeakMap<Artifacts, UpstreamCacheState>();

const stateFor = (artifacts: Artifacts): UpstreamCacheState => {
  let state = stateByArtifacts.get(artifacts);
  if (!state) {
    state = { memo: null, inflight: null };
    stateByArtifacts.set(artifacts, state);
  }
  return state;
};

const fresh = (value: AppSourceRemote | null, now = Date.now()) =>
  value !== null && value.expiresAt - MIN_REMAINING_MS > now;

const edgeCache = async (): Promise<Cache | null> => {
  try {
    return typeof caches === "undefined" ? null : await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
};

const readEdge = async (cache: Cache | null, key: string): Promise<AppSourceRemote | null> => {
  const hit = await cache?.match(key).catch(() => undefined);
  if (!hit) return null;
  const value = (await hit.json().catch(() => null)) as AppSourceRemote | null;
  return value &&
    typeof value.remote === "string" &&
    typeof value.token === "string" &&
    typeof value.expiresAt === "number"
    ? value
    : null;
};

const mint = async (artifacts: Artifacts): Promise<AppSourceRemote> => {
  const repo = await artifacts.get(UPSTREAM_REPO);
  try {
    const [info, token] = await Promise.all([
      repo.info(),
      repo.createToken("read", TOKEN_TTL_SECONDS),
    ]);
    return {
      remote: info.remote,
      token: token.plaintext,
      expiresAt: Date.parse(token.expiresAt),
    };
  } finally {
    (repo as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.();
  }
};

/**
 * Shared read-only upstream remote + token, cached in isolate memory and the edge Cache API with
 * single-flight coalescing so concurrent boots and owner `appSource.remotes` calls fan out one mint.
 */
export const readUpstreamRemote = async (
  artifacts: Artifacts,
  host: string,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<AppSourceRemote> => {
  const state = stateFor(artifacts);
  if (fresh(state.memo)) return state.memo!;
  if (state.inflight) return state.inflight;

  const key = cacheKey(host || "default");
  const pending = (async (): Promise<AppSourceRemote> => {
    const cache = await edgeCache();
    const cached = await readEdge(cache, key);
    if (fresh(cached)) {
      state.memo = cached;
      return cached!;
    }
    const minted = await mint(artifacts);
    state.memo = minted;
    if (cache) {
      const maxAge = Math.max(
        0,
        Math.floor(Math.min(CACHE_TTL_MS, minted.expiresAt - MIN_REMAINING_MS - Date.now()) / 1000),
      );
      if (maxAge > 0) {
        const write = cache
          .put(
            key,
            new Response(JSON.stringify(minted), {
              headers: { "content-type": "application/json", "cache-control": `max-age=${maxAge}` },
            }),
          )
          .catch(() => {});
        if (waitUntil) waitUntil(write);
        else await write;
      }
    }
    return minted;
  })().finally(() => {
    if (state.inflight === pending) state.inflight = null;
  });

  state.inflight = pending;
  return pending;
};

// A first install opens Stella from a prebuilt app bundle when one is offered (the launcher's
// two-stage install; scripts/build-app-bundle.mjs). APP_BUNDLE_MANIFEST_URL points at the
// published app-bundle.json; unset, launchers clone and install as before.
const bundleOffer = (manifest: string | undefined) => {
  const url = manifest?.trim();
  return url?.startsWith("https://") ? { bundle: { manifest: url } } : {};
};

// The app bundle of each branch after main (app-source-channel.ts): launchers that follow `rune` take
// `channels.rune.bundle`, and older ones only ever see `bundle`, main's.
const channelOffers = (runeManifest: string | undefined) => {
  const rune = bundleOffer(runeManifest);
  return "bundle" in rune ? { channels: { rune } } : {};
};

export const handleAppSourceBootstrap = async (
  request: Request,
  env: { ARTIFACTS: Artifacts; APP_BUNDLE_MANIFEST_URL?: string; APP_BUNDLE_MANIFEST_URL_RUNE?: string },
  ctx?: ExecutionContext,
): Promise<Response | null> => {
  const url = new URL(request.url);
  if (url.pathname !== APP_SOURCE_BOOTSTRAP_PATH) return null;
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: { allow: "POST" } });
  }
  try {
    const upstream = await readUpstreamRemote(
      env.ARTIFACTS,
      url.host,
      ctx ? (promise) => ctx.waitUntil(promise) : undefined,
    );
    return Response.json(
      { upstream, ...bundleOffer(env.APP_BUNDLE_MANIFEST_URL), ...channelOffers(env.APP_BUNDLE_MANIFEST_URL_RUNE) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    log("error", "app_source_bootstrap_failed", { message: errorMessage(error) });
    return Response.json(
      { error: "Stella's source is not available right now.", retryable: true },
      { status: 503, headers: { "retry-after": "30" } },
    );
  }
};
