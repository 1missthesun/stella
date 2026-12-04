import { WorkerEntrypoint } from "cloudflare:workers";
import {
  CLOUD_SAVES_ROOT,
  WORLD_SAVES_DIR,
  isTaskSaveKey,
} from "@stella/contracts/cloud-tool-home";
import { releasingStub } from "./rpc-release.js";
import type { WorldEntry } from "./world/types.js";
import { WORLD_READ_LIMIT_BYTES } from "./world/types.js";

/**
 * Earlier tasks' saves, read-only, as a WebDAV share a container mounts at `CLOUD_SAVES_ROOT`. The host is only
 * reachable from inside the owner's own containers (an outbound intercept), so the container is the credential.
 */
export const SANDBOX_SAVES_HOST = "saves.stella.internal";

/**
 * Mounts the share at boot; a failure leaves the folder empty and the container working. The daemon must not hold the
 * boot command's output open, or the boot waits on it forever.
 */
export const MOUNT_SAVES_SCRIPT = `set -eu
mounted() { grep -qs " ${CLOUD_SAVES_ROOT} fuse" /proc/mounts; }
if mounted; then exit 0; fi
mkdir -p ${CLOUD_SAVES_ROOT}
chmod 0755 ${CLOUD_SAVES_ROOT}
command -v rclone >/dev/null
rclone mount :webdav: ${CLOUD_SAVES_ROOT} \\
  --webdav-url http://${SANDBOX_SAVES_HOST}/ --webdav-vendor other \\
  --read-only --allow-other --uid 42424 --gid 42424 --dir-perms 0555 --file-perms 0444 \\
  --dir-cache-time 30s --attr-timeout 30s --vfs-cache-mode off --no-modtime \\
  --config /dev/null --log-file /run/stella-saves-mount.log --log-level ERROR --daemon \\
  </dev/null >/dev/null 2>&1
for _ in $(seq 1 50); do if mounted; then exit 0; fi; sleep 0.1; done
cat /run/stella-saves-mount.log >&2 2>/dev/null || true
exit 1
`;

type SavesProps = { world: string };

const xmlEscape = (value: string): string =>
  value.replace(/[<>&'"]/gu, (character) => `&#${character.charCodeAt(0)};`);

const hrefFor = (segments: readonly string[], collection: boolean): string =>
  `/${segments.map(encodeURIComponent).join("/")}${collection && segments.length > 0 ? "/" : ""}`;

const propResponse = (
  segments: readonly string[],
  entry: { kind: "dir" | "file"; size: number; mtime: number },
): string =>
  `<D:response><D:href>${xmlEscape(hrefFor(segments, entry.kind === "dir"))}</D:href><D:propstat><D:prop>` +
  (entry.kind === "dir"
    ? "<D:resourcetype><D:collection/></D:resourcetype>"
    : `<D:resourcetype/><D:getcontentlength>${entry.size}</D:getcontentlength>`) +
  `<D:getlastmodified>${new Date(entry.mtime).toUTCString()}</D:getlastmodified>` +
  "</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>";

const multistatus = (responses: readonly string[]): Response =>
  new Response(
    `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">${responses.join("")}</D:multistatus>`,
    { status: 207, headers: { "content-type": "application/xml; charset=utf-8" } },
  );

const segmentsOf = (pathname: string): string[] | null => {
  const segments: string[] = [];
  for (const raw of pathname.split("/")) {
    if (!raw) continue;
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (segment === "." || segment === ".." || segment.includes("/") || segment.includes("\0")) return null;
    segments.push(segment);
  }
  return segments;
};

const parseRange = (header: string | null, size: number): { start: number; end: number } | null | "invalid" => {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return "invalid";
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (!Number.isSafeInteger(start) || start >= size || end < start) return "invalid";
  return { start, end };
};

export class SandboxSaves extends WorkerEntrypoint<Env, SavesProps> {
  async fetch(request: Request): Promise<Response> {
    const world = releasingStub(this.env.WORLDS.getByName(this.ctx.props.world));
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") {
      return new Response(null, { headers: { dav: "1", allow: "OPTIONS, PROPFIND, GET, HEAD" } });
    }
    if (method !== "PROPFIND" && method !== "GET" && method !== "HEAD") {
      return new Response("Earlier saves are read-only.\n", { status: 405 });
    }
    const segments = segmentsOf(new URL(request.url).pathname);
    if (!segments || (segments[0] !== undefined && !isTaskSaveKey(segments[0]))) {
      return new Response("Not found.\n", { status: 404 });
    }
    if (segments.length === 0) {
      if (method !== "PROPFIND") return new Response("Not found.\n", { status: 404 });
      const self = propResponse([], { kind: "dir", size: 0, mtime: Date.now() });
      if (request.headers.get("depth") === "0") return multistatus([self]);
      const saves = await world.saves();
      return multistatus([
        self,
        ...saves.map((save) => propResponse([save.key], { kind: "dir", size: 0, mtime: save.accessedAt })),
      ]);
    }
    const stored = `${WORLD_SAVES_DIR}/${segments.join("/")}`;
    void Promise.resolve(world.touchSave(segments[0]!)).catch(() => undefined);
    const entry = (await world.stat(stored)) as WorldEntry | null;
    if (!entry || (entry.kind !== "dir" && entry.kind !== "file")) {
      return new Response("Not found.\n", { status: 404 });
    }
    const kind = entry.kind;
    if (method === "PROPFIND") {
      const self = propResponse(segments, { kind, size: entry.size, mtime: entry.mtime });
      if (kind === "file" || request.headers.get("depth") === "0") return multistatus([self]);
      const children = (await world.children(stored)) as WorldEntry[];
      return multistatus([
        self,
        ...children.flatMap((child) =>
          child.kind === "dir" || child.kind === "file"
            ? [
                propResponse([...segments, child.path.slice(child.path.lastIndexOf("/") + 1)], {
                  kind: child.kind,
                  size: child.size,
                  mtime: child.mtime,
                }),
              ]
            : [],
        ),
      ]);
    }
    if (kind !== "file") return new Response("Not a file.\n", { status: 404 });
    const range = parseRange(request.headers.get("range"), entry.size);
    if (range === "invalid") {
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${entry.size}` } });
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? entry.size - 1;
    const headers = new Headers({
      "content-type": "application/octet-stream",
      "accept-ranges": "bytes",
      "content-length": String(Math.max(0, end - start + 1)),
      "last-modified": new Date(entry.mtime).toUTCString(),
      ...(range ? { "content-range": `bytes ${start}-${end}/${entry.size}` } : {}),
    });
    if (method === "HEAD" || entry.size === 0) {
      return new Response(null, { status: range ? 206 : 200, headers });
    }
    let offset = start;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (offset > end) {
          controller.close();
          return;
        }
        const length = Math.min(WORLD_READ_LIMIT_BYTES, end - offset + 1);
        const bytes = (await world.readFile(stored, { offset, length })) as Uint8Array | null;
        if (!bytes || bytes.byteLength === 0) {
          controller.error(new Error(`${CLOUD_SAVES_ROOT}/${segments.join("/")} changed while it was read.`));
          return;
        }
        offset += bytes.byteLength;
        controller.enqueue(bytes);
      },
    });
    return new Response(body, { status: range ? 206 : 200, headers });
  }
}
