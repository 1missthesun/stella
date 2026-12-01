/// <reference path="./natives.d.ts" />
// The slice of Bun the desktop host's bridge and shared code reach: the engine → TS event stream
// (`Bun.stdin.stream()` in host/bridge.ts listen) is the app's `__runeEvent` lines, and files are
// the app sandbox's.

const g = globalThis as any;

type Waiter = (r: IteratorResult<string>) => void;
const lines: string[] = [];
let waiter: Waiter | null = null;

/** Engine → TS: one JSON line, called by the app on the JS thread. */
g.__runeEvent = (line: string) => {
  const chunk = line + "\n";
  if (waiter) {
    const w = waiter;
    waiter = null;
    w({ value: chunk, done: false });
  } else lines.push(chunk);
};

const eventStream = {
  [Symbol.asyncIterator]() {
    return {
      next(): Promise<IteratorResult<string>> {
        if (lines.length) return Promise.resolve({ value: lines.length > 1 ? lines.splice(0).join("") : lines.shift()!, done: false });
        return new Promise<IteratorResult<string>>((r) => (waiter = r));
      },
    };
  },
};

// The bridge decodes each chunk with a streaming TextDecoder; chunks here are already strings.
const Decoder = g.TextDecoder;
g.TextDecoder = class extends Decoder {
  decode(input?: any, opts?: any) {
    return typeof input === "string" ? input : super.decode(input, opts);
  }
};

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", pdf: "application/pdf",
  txt: "text/plain", md: "text/markdown", json: "application/json", csv: "text/csv", html: "text/html", mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav",
};

/**
 * Bun's `BunFile`: a Blob over a file, read when its bytes are asked for. Being a real Blob
 * matters: `new File([Bun.file(path)], name)` (the composer's attachments) copies a Blob's
 * bytes, where any other object becomes the text "[object Object]".
 */
class BunFile extends (g.Blob as { new (parts?: unknown[], opts?: { type?: string }): any }) {
  readonly name: string;
  constructor(path: string) {
    const ext = path.includes(".") ? path.split(".").pop()!.toLowerCase() : "";
    super([], { type: MIME[ext] ?? "" });
    this.name = path;
    // The file as it is now, read a range at a time when asked for (BlobPoly's file parts): its
    // size is a stat, and a File made from it holds the path rather than the bytes.
    Object.defineProperty(this, "_parts", {
      get: () => {
        const size = __native.fileSize(this.name);
        return size > 0 ? [{ path: this.name, start: 0, end: size }] : [];
      },
      configurable: true,
    });
  }
  get lastModified() { return Date.now(); }
  async exists() { return __native.fileSize(this.name) >= 0; }
  async json() { return JSON.parse(await this.text()); }
}

const file = (p: string | number | URL) => {
  if (typeof p === "number") return { stream: () => eventStream };
  return new BunFile(String(p).replace(/^file:\/\//, ""));
};

g.Bun = {
  env: g.process?.env ?? {},
  version: "phone",
  stdin: { stream: () => eventStream },
  file,
  async write(p: string, data: any) {
    if (data instanceof g.Blob && data.size > 0) {
      // A piece at a time into a file beside it, which then takes the name: a large Blob is never
      // whole in memory, and a write cut short leaves no half file.
      const part = `${p}.part`;
      __native.removeFile(part);
      let written = 0;
      for await (const chunk of data.stream() as AsyncIterable<Uint8Array>) {
        if (!__native.appendFile(part, chunk)) throw new Error(`could not write ${p}`);
        written += chunk.length;
      }
      if (!__native.moveFile(part, String(p))) throw new Error(`could not write ${p}`);
      return written;
    }
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(await new Response(data).arrayBuffer());
    __native.writeFile(String(p), bytes);
    return bytes.length;
  },
  hash(data: string | ArrayBufferView | ArrayBuffer) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    let h = 2166136261;
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 16777619);
    return h >>> 0;
  },
  sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  gc: () => {},
  shrink: () => {},
  nanoseconds: () => Math.round(__native.now() * 1e6),
  resolveSync: () => "",
  spawn() { throw new Error("Bun.spawn is not available on the phone"); },
  spawnSync() { throw new Error("Bun.spawnSync is not available on the phone"); },
};

export {};
