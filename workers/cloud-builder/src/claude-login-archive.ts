// The owner's cloud Claude logins as Claude Code keeps them on disk: a gzipped
// tar of `claude-accounts/<key>/{.credentials.json,.claude.json}`. Older
// cloud-builder versions restore and store this archive inside containers, so
// the owner's store reads it once to take over every login and keeps writing
// it, so a rollback to such a version still finds the current logins.

const BLOCK = 512;
const ROOT = "claude-accounts";
const KEY = /^[0-9a-f]{64}$/u;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;

export type ClaudeLoginFiles = { credentials: string; config?: string };

const readBytes = async (stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> => {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error("The Claude login archive is too large.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
};

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const field = (header: Uint8Array, offset: number, length: number): string => {
  const slice = header.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return text(end === -1 ? slice : slice.subarray(0, end));
};

const octal = (header: Uint8Array, offset: number, length: number): number => {
  // GNU base-256 for large values: high bit of the first byte set.
  if ((header[offset]! & 0x80) !== 0) {
    let value = 0;
    for (let index = offset + 1; index < offset + length; index += 1) value = value * 256 + header[index]!;
    return value;
  }
  const raw = field(header, offset, length).trim();
  return raw ? Number.parseInt(raw, 8) : 0;
};

const paxPath = (bytes: Uint8Array): string | undefined => {
  for (const line of text(bytes).split("\n")) {
    const match = /^\d+ path=(.*)$/u.exec(line);
    if (match) return match[1];
  }
  return undefined;
};

/** Every account's login files in a stored archive (gzip-compressed tar). */
export const readClaudeLoginArchive = async (
  body: ReadableStream<Uint8Array>,
): Promise<Map<string, ClaudeLoginFiles>> => {
  const tar = await readBytes(body.pipeThrough(new DecompressionStream("gzip")), MAX_ARCHIVE_BYTES);
  const files = new Map<string, Partial<ClaudeLoginFiles>>();
  let at = 0;
  let longName: string | undefined;
  while (at + BLOCK <= tar.byteLength) {
    const header = tar.subarray(at, at + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = at + BLOCK;
    const data = tar.subarray(dataStart, dataStart + size);
    at = dataStart + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "L") {
      longName = field(data, 0, data.byteLength);
      continue;
    }
    if (type === "x") {
      longName = paxPath(data) ?? longName;
      continue;
    }
    const magic = field(header, 257, 6);
    const prefix = magic === "ustar" ? field(header, 345, 155) : "";
    const name = longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
    longName = undefined;
    if (type !== "0" && type !== "\0") continue;
    const parts = name.replace(/^\.\//u, "").split("/");
    if (parts.length !== 3 || parts[0] !== ROOT || !KEY.test(parts[1]!)) continue;
    if (size > MAX_FILE_BYTES) continue;
    const entry = files.get(parts[1]!) ?? {};
    if (parts[2] === ".credentials.json") entry.credentials = text(data);
    else if (parts[2] === ".claude.json") entry.config = text(data);
    else continue;
    files.set(parts[1]!, entry);
  }
  const logins = new Map<string, ClaudeLoginFiles>();
  for (const [key, entry] of files) {
    if (entry.credentials) {
      logins.set(key, { credentials: entry.credentials, ...(entry.config ? { config: entry.config } : {}) });
    }
  }
  return logins;
};

const writeField = (header: Uint8Array, offset: number, length: number, value: string): void => {
  header.set(new TextEncoder().encode(value).subarray(0, length), offset);
};

const writeOctal = (header: Uint8Array, offset: number, length: number, value: number): void => {
  writeField(header, offset, length, `${value.toString(8).padStart(length - 1, "0")}\0`);
};

const tarHeader = (name: string, size: number, directory: boolean, mtime: number): Uint8Array => {
  const header = new Uint8Array(BLOCK);
  writeField(header, 0, 100, name);
  writeOctal(header, 100, 8, directory ? 0o700 : 0o600);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, Math.floor(mtime / 1000));
  header.fill(0x20, 148, 156);
  header[156] = (directory ? "5" : "0").charCodeAt(0);
  writeField(header, 257, 6, "ustar\0");
  writeField(header, 263, 2, "00");
  writeField(header, 265, 32, "root");
  writeField(header, 297, 32, "root");
  let sum = 0;
  for (const byte of header) sum += byte;
  writeField(header, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return header;
};

/** A gzip-compressed tar holding exactly these logins, the layout older versions restore. */
export const writeClaudeLoginArchive = async (
  logins: ReadonlyMap<string, ClaudeLoginFiles>,
  now = Date.now(),
): Promise<Uint8Array> => {
  const parts: Uint8Array[] = [tarHeader(`${ROOT}/`, 0, true, now)];
  const file = (name: string, content: string) => {
    const bytes = new TextEncoder().encode(content);
    parts.push(tarHeader(name, bytes.byteLength, false, now), bytes);
    const pad = (BLOCK - (bytes.byteLength % BLOCK)) % BLOCK;
    if (pad) parts.push(new Uint8Array(pad));
  };
  for (const [key, entry] of [...logins].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!KEY.test(key)) continue;
    parts.push(tarHeader(`${ROOT}/${key}/`, 0, true, now));
    file(`${ROOT}/${key}/.credentials.json`, entry.credentials);
    if (entry.config) file(`${ROOT}/${key}/.claude.json`, entry.config);
  }
  parts.push(new Uint8Array(BLOCK * 2));
  const tar = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    tar.set(part, at);
    at += part.byteLength;
  }
  return await readBytes(new Response(tar).body!.pipeThrough(new CompressionStream("gzip")), MAX_ARCHIVE_BYTES);
};
