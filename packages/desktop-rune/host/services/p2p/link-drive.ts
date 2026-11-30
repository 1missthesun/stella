// Files of a paired computer's own Drive, read on this device: the computer's `drive.fileUrl` names
// its own loopback, so the device link hands this device a URL on its own loopback instead, and
// answers it (ranges included) with the computer's file read chunk by chunk over the link.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DriveFileUrl } from "@stella/contracts/backend/drive";
import type { P2pFileChunk } from "@stella/contracts/p2p";

const PATH = "/link/drive";

type ReadDrive = (computerId: string, path: string, offset: number, length: number) => Promise<P2pFileChunk>;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "range",
  "access-control-expose-headers": "content-range, content-length, accept-ranges",
};

const safeHeaderName = (name: string) => name.replace(/[^\w .()-]/g, "_").slice(0, 200) || "file";

export function linkDrive(baseUrl: () => string, readDrive: ReadDrive) {
  const key = randomBytes(32);
  const sign = (parts: string[]) => createHmac("sha256", key).update(parts.join("\n")).digest("base64url");
  const fields = ["c", "p", "n", "t", "z", "e"] as const;

  const url = (computerId: string, file: DriveFileUrl): string => {
    const values = [computerId, file.path, file.name, file.contentType, String(file.sizeBytes), String(file.expiresAt)];
    const query = new URLSearchParams(fields.map((field, index) => [field, values[index]!]));
    query.set("s", sign(values));
    return `${baseUrl()}${PATH}?${query}`;
  };

  const stream = (computerId: string, path: string, start: number, end: number) => {
    let offset = start;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (offset > end) return controller.close();
        try {
          const chunk = await readDrive(computerId, path, offset, end + 1 - offset);
          const bytes = Buffer.from(chunk.data, "base64");
          if (bytes.length === 0) return controller.close();
          const wanted = bytes.subarray(0, end + 1 - offset);
          offset += wanted.length;
          controller.enqueue(new Uint8Array(wanted));
          if (chunk.done) controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
  };

  const handle = (request: Request, at: URL): Promise<Response> | null => {
    if (at.pathname !== PATH) return null;
    if (request.method === "OPTIONS") return Promise.resolve(new Response(null, { status: 204, headers: CORS }));
    if (request.method !== "GET" && request.method !== "HEAD") return null;
    const values = fields.map((field) => at.searchParams.get(field) ?? "");
    const expected = Buffer.from(sign(values));
    const given = Buffer.from(at.searchParams.get("s") ?? "");
    if (expected.length !== given.length || !timingSafeEqual(expected, given) || !(Number(values[5]) > Date.now())) {
      return Promise.resolve(new Response("Forbidden", { status: 403, headers: CORS }));
    }
    const [computerId, path, name, contentType, sizeText] = values as [string, string, string, string, string];
    const size = Number(sizeText);
    const headers = {
      ...CORS,
      "content-type": contentType || "application/octet-stream",
      "content-disposition": `inline; filename="${safeHeaderName(name)}"`,
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=3600",
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) {
        return Promise.resolve(new Response(null, { status: 416, headers: { ...CORS, "content-range": `bytes */${size}` } }));
      }
      status = 206;
    }
    const extra: Record<string, string> = { "content-length": String(Math.max(0, end - start + 1)) };
    if (status === 206) extra["content-range"] = `bytes ${start}-${end}/${size}`;
    const body = request.method === "HEAD" || size === 0 ? null : stream(computerId, path, start, end);
    return Promise.resolve(new Response(body, { status, headers: { ...headers, ...extra } }));
  };

  return { url, handle };
}
