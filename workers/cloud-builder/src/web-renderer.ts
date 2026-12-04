import { WEB_RENDERER_UPLOAD_PREFIX } from "@stella/contracts/backend/app-source";
import type { RpcResponse } from "@stella/contracts/backend/protocol";
import { readBodyBytes } from "./http/body.js";
import { requireCaller } from "./http/caller.js";
import { fail, failRpcError } from "./http/response.js";
import { TREE_SHA_PATTERN, webRendererPrefix } from "./owner-store/domains/app-source.js";
import { ownerGateStub } from "./rpc-release.js";

export const WEB_RENDERER_PUBLIC_PREFIX = "/web-renderer/";

const MAX_TAR_BYTES = 64 * 1024 * 1024;
/** R2 operations count as subrequests; stay well under the per-request limit. */
const MAX_FILES = 800;
const PUT_CONCURRENCY = 16;
const FORK_NAME_PATTERN = /^u-[0-9a-f]{24}$/;
const SERVE_CACHE_NAME = "stella-web-renderer-v1";
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

type WebRendererEnv = Pick<Cloudflare.Env, "OWNER_GATES" | "CLOUD_BUILDER_PUBLIC_URL" | "APP_BUILDS">;

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  txt: "text/plain; charset=utf-8",
};

const contentTypeOf = (path: string) =>
  CONTENT_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

const cleanPath = (raw: string): string | null => {
  const path = raw.replace(/^\.\//, "");
  if (!path || path.startsWith("/") || path.includes("\\")) return null;
  const parts = path.split("/");
  return parts.some((part) => part === "" || part === "." || part === "..") ? null : path;
};

const etagMatches = (ifNoneMatch: string | null, etag: string | null): boolean => {
  if (!ifNoneMatch || !etag) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") return true;
  const target = etag.replace(/^W\//u, "");
  return trimmed.split(",").some((part) => part.trim().replace(/^W\//u, "") === target);
};

const openServeCache = async (): Promise<Cache | null> => {
  try {
    return typeof caches === "undefined" ? null : await caches.open(SERVE_CACHE_NAME);
  } catch {
    return null;
  }
};

const decoder = new TextDecoder();
const field = (block: Uint8Array, start: number, length: number) => {
  const bytes = block.subarray(start, start + length);
  const end = bytes.indexOf(0);
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end));
};

export const readTar = (archive: Uint8Array): Array<{ path: string; bytes: Uint8Array }> => {
  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  let offset = 0;
  let paxPath: string | null = null;
  while (offset + 512 <= archive.byteLength) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Bad tar entry size.");
    const type = String.fromCharCode(header[156] ?? 0);
    const body = archive.subarray(offset + 512, offset + 512 + size);
    if (body.byteLength !== size) throw new Error("Truncated tar archive.");
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      paxPath = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(decoder.decode(body))?.[1] ?? null;
      continue;
    }
    if (type === "g" || type === "5") continue;
    if (type !== "0" && type !== "\0") throw new Error("The archive may only hold files.");
    const prefix = field(header, 345, 155);
    const name = paxPath ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
    paxPath = null;
    const path = cleanPath(name);
    if (!path) throw new Error(`Bad path in archive: ${name}`);
    files.push({ path, bytes: body });
  }
  return files;
};

const ownerInternal = async (
  env: WebRendererEnv,
  ownerId: string,
  ownerGeneration: string,
  name: string,
  args: unknown,
): Promise<unknown> => {
  const response = (await ownerGateStub(env.OWNER_GATES, ownerId).ownerInternal({
    name,
    args,
    ownerGeneration,
  })) as RpcResponse;
  if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
  return response.value;
};

const putFiles = async (
  bucket: R2Bucket,
  prefix: string,
  files: Array<{ path: string; bytes: Uint8Array }>,
): Promise<void> => {
  const workers = Math.min(PUT_CONCURRENCY, files.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed) {
      const index = next;
      if (index >= files.length) return;
      next = index + 1;
      const file = files[index]!;
      try {
        await bucket.put(`${prefix}${file.path}`, file.bytes, {
          httpMetadata: { contentType: contentTypeOf(file.path) },
        });
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
};

const upload = async (
  request: Request,
  env: WebRendererEnv,
  treeSha: string,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> => {
  const verified = await requireCaller(request, env);
  if (!verified.ok) return failRpcError(verified.error);
  const { caller } = verified;
  const archive = await readBodyBytes(request, MAX_TAR_BYTES);
  if (!archive.ok) {
    return fail(archive.status, archive.status === 413 ? "The renderer is too large." : archive.error);
  }
  let files: Array<{ path: string; bytes: Uint8Array }>;
  try {
    files = readTar(archive.value);
  } catch (error) {
    return fail(400, error instanceof Error ? error.message : String(error));
  }
  if (!files.some((file) => file.path === "index.html")) return fail(400, "The renderer has no index.html.");
  if (files.length > MAX_FILES) return fail(413, "The renderer has too many files.");

  try {
    const ownerGeneration = (await ownerGateStub(env.OWNER_GATES, caller.ownerId).snapshot()).ownerGeneration;
    const {
      forkName,
      treeSha: currentTreeSha,
      previousTreeSha,
    } = (await ownerInternal(env, caller.ownerId, ownerGeneration, "appSource.webRendererFork", {})) as {
      forkName: string | null;
      treeSha?: string | null;
      previousTreeSha?: string | null;
    };
    if (!forkName) return fail(409, "You have no copy of Stella's source yet.");
    const prefix = `${webRendererPrefix(forkName)}${treeSha}/`;

    // Renderer IDs are immutable hashes of the git tree and only recorded after every file lands in R2.
    // If this tree is already current or previous and present in R2, skip re-uploading every asset.
    const alreadyKnown = currentTreeSha === treeSha || previousTreeSha === treeSha;
    const alreadyStored = alreadyKnown ? (await env.APP_BUILDS.head(`${prefix}index.html`)) !== null : false;
    if (!alreadyStored) {
      await putFiles(env.APP_BUILDS, prefix, files);
    }

    if (!alreadyStored || currentTreeSha !== treeSha) {
      const { retired } = (await ownerInternal(env, caller.ownerId, ownerGeneration, "appSource.recordWebRenderer", {
        treeSha,
      })) as { retired: string | null };
      if (retired) waitUntil(sweep(env.APP_BUILDS, `${webRendererPrefix(forkName)}${retired}/`));
    }
    return Response.json({ path: `u/${forkName}/${treeSha}/`, files: files.length });
  } catch (error) {
    const code = (error as { code?: string }).code;
    console.error(JSON.stringify({
      event: "web_renderer_upload_failed",
      code,
      message: error instanceof Error ? error.message : String(error),
    }));
    return fail(code === "CONFLICT" ? 409 : 503, "The renderer couldn't be stored. Try again.");
  }
};

const sweep = async (bucket: R2Bucket, prefix: string) => {
  let cursor: string | undefined;
  do {
    const listing = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    if (listing.objects.length > 0) await bucket.delete(listing.objects.map((entry) => entry.key));
    cursor = listing.truncated ? listing.cursor : undefined;
  } while (cursor);
};

const assetHeaders = (contentType: string, etag: string, size?: number): Record<string, string> => ({
  "content-type": contentType,
  "cache-control": IMMUTABLE_CACHE_CONTROL,
  "x-content-type-options": "nosniff",
  etag,
  ...(typeof size === "number" ? { "content-length": String(size) } : {}),
});

const serve = async (
  request: Request,
  env: WebRendererEnv,
  rest: string,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "Method not allowed.");
  const [forkName = "", treeSha = "", ...parts] = rest.split("/");
  const file = parts.length === 0 || parts.at(-1) === "" ? [...parts.filter(Boolean), "index.html"].join("/") : parts.join("/");
  let path: string | null;
  try {
    path = cleanPath(decodeURIComponent(file));
  } catch {
    path = null;
  }
  if (!FORK_NAME_PATTERN.test(forkName) || !TREE_SHA_PATTERN.test(treeSha) || !path) {
    return fail(404, "Not found.");
  }

  const ifNoneMatch = request.headers.get("if-none-match");
  const cacheKey = `https://web-renderer.internal/${forkName}/${treeSha}/${path}`;
  const cache = await openServeCache();
  const cached = await cache?.match(cacheKey).catch(() => undefined);
  if (cached && cached.ok) {
    const etag = cached.headers.get("etag");
    if (etagMatches(ifNoneMatch, etag)) {
      await cached.body?.cancel().catch(() => {});
      return new Response(null, {
        status: 304,
        headers: {
          "cache-control": IMMUTABLE_CACHE_CONTROL,
          "x-content-type-options": "nosniff",
          ...(etag ? { etag } : {}),
        },
      });
    }
    if (request.method === "HEAD") {
      await cached.body?.cancel().catch(() => {});
      return new Response(null, { status: 200, headers: cached.headers });
    }
    return cached;
  }

  const key = `${webRendererPrefix(forkName)}${treeSha}/${path}`;
  if (request.method === "HEAD") {
    const head = await env.APP_BUILDS.head(key);
    if (!head) return fail(404, "Not found.");
    const headers = assetHeaders(head.httpMetadata?.contentType ?? contentTypeOf(path), head.httpEtag, head.size);
    if (etagMatches(ifNoneMatch, head.httpEtag)) {
      return new Response(null, {
        status: 304,
        headers: {
          "cache-control": IMMUTABLE_CACHE_CONTROL,
          "x-content-type-options": "nosniff",
          etag: head.httpEtag,
        },
      });
    }
    return new Response(null, { status: 200, headers });
  }

  const object = ifNoneMatch
    ? await env.APP_BUILDS.get(key, { onlyIf: new Headers({ "if-none-match": ifNoneMatch }) })
    : await env.APP_BUILDS.get(key);
  if (!object) return fail(404, "Not found.");
  const headers = assetHeaders(object.httpMetadata?.contentType ?? contentTypeOf(path), object.httpEtag, object.size);
  const body = "body" in object ? (object as R2ObjectBody).body : null;
  if (!body || etagMatches(ifNoneMatch, object.httpEtag)) {
    if (body) await body.cancel().catch(() => {});
    return new Response(null, {
      status: 304,
      headers: {
        "cache-control": IMMUTABLE_CACHE_CONTROL,
        "x-content-type-options": "nosniff",
        etag: object.httpEtag,
      },
    });
  }

  const response = new Response(body, { status: 200, headers });
  if (cache) {
    waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
  }
  return response;
};

export const handleWebRendererRoute = async (
  request: Request,
  env: WebRendererEnv,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response | null> => {
  const path = new URL(request.url).pathname;
  if (path.startsWith(WEB_RENDERER_PUBLIC_PREFIX)) {
    return await serve(request, env, path.slice(WEB_RENDERER_PUBLIC_PREFIX.length), waitUntil);
  }
  if (!path.startsWith(WEB_RENDERER_UPLOAD_PREFIX)) return null;
  const treeSha = path.slice(WEB_RENDERER_UPLOAD_PREFIX.length);
  if (!TREE_SHA_PATTERN.test(treeSha)) return fail(404, "Not found.");
  if (request.method !== "PUT") return fail(405, "Method not allowed.");
  return await upload(request, env, treeSha, waitUntil);
};
