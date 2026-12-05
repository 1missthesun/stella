// Folders for Stella Views on the desktop (`stella.pickFolder()`, `stella.folders()` and a folder's methods). A
// view reaches the files of a folder only after the user picked it for that view, and only inside it:
//
// - Grants: a pick is kept for the view's own file (`<data>/views/folder-grants/<hash>.json`), so the App finds its
//   folders again after a restart (`folders()`); no other view sees them. A view with no file of its own here (a
//   preview of an older version) gets none.
// - The jail: the view names files by paths relative to the folder (@stella/views/folders refuses "..", absolute
//   paths and device names). Every call resolves the folder's real path again and checks that the real path of
//   what it touches (the parent of what it creates, or the target a link leads to) is still inside it, so neither
//   a link nor a folder swapped for one leads out. Files open without following a link at the last step, and
//   writes land through a new temporary file renamed into place. Stella's own data (keys, sign-ins, memories) is
//   never reachable, even inside a picked folder; only its outputs are.
// - Removing moves to the system's Trash (os-trash.ts).
import { closeSync, constants, copyFileSync, cpSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { basename, isAbsolute, join, parse as parsePath, relative, sep } from "node:path";
import { FOLDER_LIMITS, folderListOptions, folderPath, folderSegments, isFolderOp, type FolderEntry, type FolderReply } from "@stella/views/folders";
import { VIEW_FILE_LIMITS, base64Size, fileContentOf, fileTypeOf, pickOptionsOf } from "@stella/views/picked-files";
import type { ViewCallContext, ViewCapabilities } from "@stella/views/session";
import type { engine as BridgeEngine } from "../bridge";
import type { ViewFileStore } from "./view-files";
import { moveToTrash } from "./os-trash";

type Engine = typeof BridgeEngine;
type Grant = { id: string; path: string; name: string; at: number };
type GrantFile = { file: string; folders: Grant[] };

const WINDOWS = process.platform === "win32";
const O_NOFOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

/** Whether `path` is `root` or inside it (both real paths). */
export const within = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

const real = (path: string): string => realpathSync.native(path);

const notFound = (rel: string) => new Error(`Nothing is at "${rel}" in the folder`);
const outside = (rel: string) => new Error(`"${rel}" leads outside the folder, so the view can't reach it`);

export type FolderHostOptions = {
  /** Stella's data folder: never reachable from a view, except its outputs. */
  dataDir: () => string;
  /**
   * The view's own file, which its folders are kept for; null when the view can't hold folders (it has no file
   * here, or it is a preview).
   */
  keyOf: (viewId: string) => string | null;
};

export function viewFolderCapabilities(engine: Engine, store: ViewFileStore, options: FolderHostOptions): ViewCapabilities {
  const cache = new Map<string, GrantFile>();
  const grantsDir = () => join(options.dataDir(), "views", "folder-grants");
  const grantFile = (key: string) => join(grantsDir(), `${createHash("sha256").update(key).digest("hex").slice(0, 40)}.json`);
  const load = (key: string): GrantFile => {
    let grants = cache.get(key);
    if (grants) return grants;
    grants = { file: key, folders: [] };
    try {
      const saved = JSON.parse(readFileSync(grantFile(key), "utf8")) as GrantFile;
      if (saved?.file === key && Array.isArray(saved.folders)) {
        grants.folders = saved.folders.filter((g) => g && typeof g.id === "string" && typeof g.path === "string" && isAbsolute(g.path));
      }
    } catch {
      // None yet.
    }
    cache.set(key, grants);
    return grants;
  };
  const save = (grants: GrantFile) => {
    mkdirSync(grantsDir(), { recursive: true, mode: 0o700 });
    const file = grantFile(grants.file);
    writeFileSync(`${file}.tmp`, JSON.stringify(grants), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  const keyFor = (context: ViewCallContext): string => {
    const key = options.keyOf(context.viewId);
    if (!key) throw new Error("Folders work in a View or App the view tool made, open on this computer");
    return key;
  };

  /** Stella's own data, outside its outputs. */
  const protectedAt = (path: string): boolean => {
    let data: string;
    try {
      data = real(options.dataDir());
    } catch {
      return false;
    }
    if (!within(data, path)) return false;
    return !within(join(data, "outputs"), path);
  };
  /** Whether moving, copying or trashing `path` would carry Stella's own data with it. */
  const holdsData = (path: string): boolean => {
    try {
      return within(path, real(options.dataDir()));
    } catch {
      return false;
    }
  };
  const guard = (path: string, rel: string) => {
    if (protectedAt(path)) throw new Error(`"${rel || "."}" is Stella's own data, which views can't reach`);
  };

  /** The folder's real path now, or why it can't be used. */
  const rootOf = (grant: Grant): string => {
    let root: string;
    try {
      root = real(grant.path);
    } catch {
      throw new Error(`The folder "${grant.name}" isn't there anymore: pick it again`);
    }
    if (root !== grant.path) throw new Error(`The folder "${grant.name}" moved or changed: pick it again`);
    if (!statSync(root).isDirectory()) throw new Error(`"${grant.name}" isn't a folder anymore`);
    return root;
  };

  type Spot = { root: string; segments: string[]; rel: string; abs: string; parent: string };
  /**
   * Where `rel` is under the folder: its absolute path through the real path of its parent, which must be inside
   * the folder (so no link above it leads out). `create` makes the missing folders above it, one at a time.
   */
  const locate = (grant: Grant, relInput: unknown, how: { create?: boolean; allowRoot?: boolean } = {}): Spot => {
    const root = rootOf(grant);
    const segments = folderSegments(relInput, { windows: WINDOWS, allowRoot: how.allowRoot === true });
    const rel = folderPath(segments);
    if (!segments.length) return { root, segments, rel, abs: root, parent: root };
    let parent = root;
    for (const name of segments.slice(0, -1)) {
      const next = join(parent, name);
      let st: Stats | null = null;
      try {
        st = lstatSync(next);
      } catch {
        if (!how.create) throw notFound(rel);
        mkdirSync(next);
        parent = next;
        continue;
      }
      const resolved = st.isSymbolicLink() ? real(next) : next;
      if (!within(root, resolved)) throw outside(rel);
      if (!statSync(resolved).isDirectory()) throw new Error(`"${name}" in "${rel}" is a file, not a folder`);
      parent = resolved;
    }
    const realParent = real(parent);
    if (!within(root, realParent)) throw outside(rel);
    const abs = join(realParent, segments[segments.length - 1]!);
    guard(abs, rel);
    return { root, segments, rel, abs, parent: realParent };
  };

  /** What's at a spot, following a link only when it stays inside the folder; null when nothing is there. */
  const existing = (spot: Spot): { path: string; st: Stats; link: boolean } | null => {
    let st: Stats;
    try {
      st = lstatSync(spot.abs);
    } catch {
      return null;
    }
    if (!st.isSymbolicLink()) return { path: spot.abs, st, link: false };
    let target: string;
    try {
      target = real(spot.abs);
    } catch {
      return null;
    }
    if (!within(spot.root, target)) throw outside(spot.rel);
    guard(target, spot.rel);
    return { path: target, st: statSync(target), link: true };
  };
  const must = (spot: Spot) => {
    const found = existing(spot);
    if (!found) throw notFound(spot.rel);
    return found;
  };

  const entryOf = (name: string, rel: string, st: Stats): FolderEntry => {
    const dir = st.isDirectory();
    const created = st.birthtimeMs > 0 ? Math.round(st.birthtimeMs) : 0;
    return {
      name,
      path: rel,
      kind: dir ? "folder" : "file",
      size: dir ? 0 : st.size,
      modified: Math.round(st.mtimeMs),
      ...(created ? { created } : {}),
      type: dir ? "" : fileTypeOf(name),
    };
  };
  const entryAt = (spot: Spot): FolderEntry => {
    const found = must(spot);
    return entryOf(spot.segments.length ? spot.segments[spot.segments.length - 1]! : basename(spot.root), spot.rel, found.st);
  };

  /** Reads a whole file (up to `max` bytes) without following a link at the last step. */
  const readWhole = (path: string, rel: string, max: number): Buffer => {
    const fd = openSync(path, constants.O_RDONLY | O_NOFOLLOW);
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) throw new Error(`"${rel}" is a folder, not a file`);
      if (st.size > max) throw new Error(`"${rel}" is ${Math.round(st.size / 1024 / 1024)} MB; views read files up to ${max / 1024 / 1024} MB (use folder.file() to show or keep a bigger one)`);
      const out = Buffer.allocUnsafe(st.size);
      let offset = 0;
      while (offset < st.size) {
        const n = readSync(fd, out, offset, st.size - offset, offset);
        if (n <= 0) break;
        offset += n;
      }
      return out.subarray(0, offset);
    } finally {
      closeSync(fd);
    }
  };

  /** Puts a new file in place through a temporary file beside it: `fill` writes the temporary file. */
  const replaceFile = (spot: Spot, overwrite: boolean, fill: (tmp: string) => void): FolderEntry => {
    let st: Stats | null = null;
    try {
      st = lstatSync(spot.abs);
    } catch {
      // A new file.
    }
    if (st?.isDirectory()) throw new Error(`"${spot.rel}" is a folder`);
    if (st && !overwrite) throw new Error(`"${spot.rel}" already exists`);
    const tmp = join(spot.parent, `.${basename(spot.abs).slice(0, 80)}.stella-${randomBytes(4).toString("hex")}.tmp`);
    try {
      fill(tmp);
      renameSync(tmp, spot.abs);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
    return entryAt(spot);
  };

  const list = (grant: Grant, relInput: unknown, raw: unknown): FolderEntry[] => {
    const opts = folderListOptions(raw);
    const start = locate(grant, relInput ?? "", { allowRoot: true });
    const found = must(start);
    if (!found.st.isDirectory()) throw new Error(`"${start.rel}" is a file, not a folder`);
    const out: FolderEntry[] = [];
    const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: found.path, rel: start.rel, depth: 0 }];
    while (queue.length && out.length < opts.max) {
      const { dir, rel, depth } = queue.shift()!;
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      const rows: Array<{ entry: FolderEntry; abs: string; dirLink: boolean }> = [];
      for (const name of names) {
        if (!opts.hidden && name.startsWith(".")) continue;
        const abs = join(dir, name);
        if (protectedAt(abs)) continue;
        let st: Stats;
        let link = false;
        try {
          st = lstatSync(abs);
          if (st.isSymbolicLink()) {
            link = true;
            const target = real(abs);
            if (!within(start.root, target) || protectedAt(target)) continue;
            st = statSync(target);
          }
        } catch {
          continue;
        }
        if (!st.isDirectory() && !st.isFile()) continue;
        rows.push({ entry: entryOf(name, rel ? `${rel}/${name}` : name, st), abs, dirLink: link && st.isDirectory() });
      }
      rows.sort((a, b) => (a.entry.kind === b.entry.kind ? a.entry.name.localeCompare(b.entry.name) : a.entry.kind === "folder" ? -1 : 1));
      for (const row of rows) {
        if (out.length >= opts.max) break;
        out.push(row.entry);
        // A linked folder is listed but not walked into (no loops).
        if (opts.recursive && row.entry.kind === "folder" && !row.dirLink && depth + 1 < FOLDER_LIMITS.depth) queue.push({ dir: row.abs, rel: row.entry.path, depth: depth + 1 });
      }
    }
    return out;
  };

  const ensureFolder = (spot: Spot): FolderEntry => {
    const found = existing(spot);
    if (found) {
      if (!found.st.isDirectory()) throw new Error(`"${spot.rel}" is a file`);
      return entryAt(spot);
    }
    mkdirSync(spot.abs);
    return entryAt(spot);
  };

  const moveOrCopy = (grant: Grant, fromRel: unknown, toRel: unknown, raw: unknown, copy: boolean): FolderEntry => {
    const overwrite = Boolean((raw as { overwrite?: unknown } | null)?.overwrite);
    const from = locate(grant, fromRel);
    let st: Stats;
    try {
      st = lstatSync(from.abs);
    } catch {
      throw notFound(from.rel);
    }
    // A link is moved as itself; copying one copies what it leads to, which must be inside.
    const source = copy && st.isSymbolicLink() ? must(from).path : from.abs;
    if (copy && st.isSymbolicLink()) st = statSync(source);
    if (st.isDirectory() && holdsData(source)) throw new Error(`"${from.rel}" holds Stella's own data, which views can't move or copy`);
    const to = locate(grant, toRel, { create: true });
    if (to.abs === from.abs) return entryAt(to);
    if (st.isDirectory() && within(from.abs, to.abs)) throw new Error(`"${from.rel}" can't go inside itself`);
    let there: Stats | null = null;
    try {
      there = lstatSync(to.abs);
    } catch {
      // Free.
    }
    // A rename that only changes letters' case finds the same file at both names on some systems.
    const sameFile = there !== null && !copy && there.ino === st.ino && there.dev === st.dev;
    if (there && !sameFile) {
      if (!overwrite) throw new Error(`"${to.rel}" already exists (pass { overwrite: true } to replace it)`);
      if (there.isDirectory() || st.isDirectory()) throw new Error(`"${to.rel}" is there already; only a file replaces a file`);
    }
    if (copy) {
      if (st.isDirectory()) cpSync(source, to.abs, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
      else copyFileSync(source, to.abs, overwrite ? 0 : constants.COPYFILE_EXCL);
      return entryAt(to);
    }
    try {
      renameSync(from.abs, to.abs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      cpSync(from.abs, to.abs, { recursive: true, errorOnExist: !overwrite, force: overwrite, verbatimSymlinks: true });
      rmSync(from.abs, { recursive: true, force: true });
    }
    return entryAt(to);
  };

  const grantOf = (context: ViewCallContext, id: unknown): Grant => {
    const grants = load(keyFor(context));
    const grant = grants.folders.find((g) => g.id === id);
    if (!grant) throw new Error("That folder isn't this view's anymore: pick it again with stella.pickFolder()");
    return grant;
  };
  const replyOf = (grant: Grant): FolderReply => ({ id: grant.id, name: grant.name, path: grant.path });

  return {
    pickFolder: async (_args, context) => {
      const key = keyFor(context);
      const picked = (await engine.dialog.openFolder({}))?.[0];
      if (!picked) return null;
      let path: string;
      try {
        path = real(picked);
      } catch {
        throw new Error(`${picked} isn't there`);
      }
      if (!statSync(path).isDirectory()) throw new Error(`${picked} isn't a folder`);
      if (parsePath(path).root === path) throw new Error("A whole disk can't be a view's folder: pick a folder on it");
      if (protectedAt(path)) throw new Error("That's Stella's own data, which views can't reach: pick another folder");
      const grants = load(key);
      let grant = grants.folders.find((g) => g.path === path);
      if (grant) grant.at = Date.now();
      else {
        grant = { id: randomBytes(9).toString("base64url"), path, name: basename(path) || path, at: Date.now() };
        grants.folders.push(grant);
        grants.folders.sort((a, b) => b.at - a.at);
        grants.folders.splice(FOLDER_LIMITS.grantsPerView);
      }
      save(grants);
      return replyOf(grant);
    },
    folders: async (_args, context) => {
      const key = options.keyOf(context.viewId);
      if (!key) return [];
      return load(key)
        .folders.filter((g) => {
          try {
            return real(g.path) === g.path && statSync(g.path).isDirectory();
          } catch {
            return false;
          }
        })
        .sort((a, b) => b.at - a.at)
        .map(replyOf);
    },
    folder: async ([id, op, ...args], context) => {
      if (!isFolderOp(op)) throw new Error(`A folder can't ${String(op)}`);
      const grant = grantOf(context, id);
      const [a, b, c] = args;
      try {
        switch (op) {
          case "list":
            return list(grant, a, b);
          case "stat": {
            const spot = locate(grant, a ?? "", { allowRoot: true });
            return existing(spot) ? entryAt(spot) : null;
          }
          case "readText": {
            const spot = locate(grant, a);
            return readWhole(must(spot).path, spot.rel, FOLDER_LIMITS.readBytes).toString("utf8");
          }
          case "readBytes": {
            const spot = locate(grant, a);
            return readWhole(must(spot).path, spot.rel, FOLDER_LIMITS.readBytes).toString("base64");
          }
          case "file": {
            const spot = locate(grant, a);
            const found = must(spot);
            if (!found.st.isFile()) throw new Error(`"${spot.rel}" is a folder, not a file`);
            const size = pickOptionsOf(b, false).imageSize;
            return await store.describe(found.path, context.viewId, size);
          }
          case "writeText": {
            const spot = locate(grant, a, { create: true });
            const text = typeof b === "string" ? b : String(b ?? "");
            return replaceFile(spot, true, (tmp) => writeFileSync(tmp, text, { flag: "wx" }));
          }
          case "writeBytes": {
            const spot = locate(grant, a, { create: true });
            const content = fileContentOf(b, basename(spot.abs));
            if (content.kind === "held") {
              const file = store.held.get(context.viewId, content.id);
              return replaceFile(spot, true, (tmp) => copyFileSync(file.path, tmp, constants.COPYFILE_EXCL));
            }
            if (content.kind === "bytes" && base64Size(content.base64) > VIEW_FILE_LIMITS.readBytes) throw new Error(`Bytes from a view can be up to ${VIEW_FILE_LIMITS.readBytes / 1024 / 1024} MB`);
            const body = content.kind === "text" ? Buffer.from(content.text, "utf8") : Buffer.from(content.base64, "base64");
            return replaceFile(spot, true, (tmp) => writeFileSync(tmp, body, { flag: "wx" }));
          }
          case "mkdir":
            return ensureFolder(locate(grant, a, { create: true }));
          case "move":
            return moveOrCopy(grant, a, b, c, false);
          case "copy":
            return moveOrCopy(grant, a, b, c, true);
          case "remove": {
            const spot = locate(grant, a);
            try {
              lstatSync(spot.abs);
            } catch {
              throw notFound(spot.rel);
            }
            if (holdsData(spot.abs)) throw new Error(`"${spot.rel}" holds Stella's own data, which views can't remove`);
            moveToTrash(spot.abs);
            return null;
          }
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") throw new Error(`Nothing is at "${String(a ?? "")}" in the folder`);
        if (code === "EACCES" || code === "EPERM") throw new Error(`The system won't let Stella ${op === "list" || op.startsWith("read") || op === "stat" || op === "file" ? "read" : "change"} "${String(a ?? "")}"`);
        if (code === "ELOOP") throw outside(String(a ?? ""));
        if (code === "EEXIST") throw new Error(`"${String(b ?? a ?? "")}" already exists`);
        throw error;
      }
      return null;
    },
  };
}
