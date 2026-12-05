import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { Conversation, Cursor } from "@earendil-works/pi-durable";
import {
  carriesStellaUpdateNote,
  newsStellaUpdates,
  readStellaUpdatesFile,
  STELLA_UPDATES_FILE,
  stellaUpdateNoteText,
  type AppliedStellaUpdate,
} from "@stella/contracts/stella-updates";

/**
 * The runtime's side of telling the orchestrator that Stella changed (contracts `stella-updates.ts`): reads what the
 * host recorded, and says which updates a conversation hasn't been told yet. Being told is read from the conversation
 * itself (a note in it since the update), so it holds across restarts and needs no record of its own here.
 */
export type StellaUpdateNotes = ReturnType<typeof createStellaUpdateNotes>;

const PAGE = 50;
const MAX_HIGHLIGHTS = 8;
/** How long a note handed to an input counts as on its way into the conversation. */
const GIVING_MS = 60_000;

const textsOf = (message: Message): string[] =>
  message.role !== "user"
    ? []
    : typeof message.content === "string"
      ? [message.content]
      : message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));

export const createStellaUpdateNotes = (options: {
  dataDir: string;
  computer: () => { name: string; deviceId?: string };
  report(error: unknown): void;
}) => {
  const file = path.join(options.dataDir, "state", STELLA_UPDATES_FILE);
  let read: { signature: string; updates: AppliedStellaUpdate[] } | undefined;
  /** Per conversation: updates it was seen to have been told (or that came before it began), never asked again. */
  const settled = new WeakMap<Conversation, Set<string>>();
  /** Per conversation: notes just handed to an input not yet in it, so a second input at the same moment skips them. */
  const giving = new WeakMap<Conversation, Map<string, number>>();

  /** The updates still news, oldest first. Cheap when nothing changed: one stat. */
  const news = async (): Promise<AppliedStellaUpdate[]> => {
    let signature: string;
    try {
      const info = await stat(file);
      signature = `${info.mtimeMs}:${info.size}`;
    } catch {
      read = undefined;
      return [];
    }
    if (read?.signature !== signature) {
      try {
        read = { signature, updates: readStellaUpdatesFile(JSON.parse(await readFile(file, "utf8"))).updates };
      } catch (error) {
        options.report(error);
        read = { signature, updates: [] };
      }
    }
    return newsStellaUpdates({ updates: read.updates }, Date.now());
  };

  const releaseHighlights = async (release: number | undefined): Promise<string[] | undefined> => {
    if (!release) return undefined;
    try {
      const { stellaReleases } = await import("@stella/contracts/stella-releases");
      const entry = stellaReleases.find((candidate) => candidate.release === release);
      return entry?.highlights
        ?.map((note) => (typeof note === "string" ? note : `${note.product}: ${note.text}`))
        .slice(0, MAX_HIGHLIGHTS);
    } catch {
      return undefined;
    }
  };

  /**
   * A change to the runtime the host hasn't said is running yet: this runtime runs it only if it started after the
   * change went in (the host marks a change swapped in without a restart itself).
   */
  const withRuntime = (update: AppliedStellaUpdate): AppliedStellaUpdate =>
    update.took !== "runtime" || update.runtime
      ? update
      : { ...update, runtime: performance.timeOrigin > update.at ? "running" : "pending" };

  const noteText = async (update: AppliedStellaUpdate): Promise<string> =>
    stellaUpdateNoteText(
      withRuntime(update),
      options.computer(),
      update.kind === "version" ? await releaseHighlights(update.release) : undefined,
    );

  /**
   * The updates `root` hasn't been told yet: newer than something already in it (a conversation begun after an
   * update starts from a Stella that already has it) and with no note of them in it since.
   */
  const untold = async (root: Conversation, updates: readonly AppliedStellaUpdate[], context: Context): Promise<AppliedStellaUpdate[]> => {
    const known = settled.get(root) ?? new Set<string>();
    settled.set(root, known);
    const given = giving.get(root);
    const open = updates.filter((update) => {
      if (known.has(update.id)) return false;
      const at = given?.get(update.id);
      return at === undefined || performance.now() - at > GIVING_MS;
    });
    if (open.length === 0) return [];
    const before = new Set<string>();
    const told = new Set<string>();
    const done = () => open.every((update) => before.has(update.id) || told.has(update.id));
    let cursor: Cursor | undefined;
    scan: do {
      const page = await root.entries({}, PAGE, cursor, context);
      for (const entry of page.items) {
        for (const message of entry.model ?? []) {
          for (const update of open) {
            if (before.has(update.id) || told.has(update.id)) continue;
            if (message.timestamp < update.at) before.add(update.id);
            else if (textsOf(message).some((text) => carriesStellaUpdateNote(text, update))) told.add(update.id);
          }
          if (done()) break scan;
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    for (const id of told) known.add(id);
    // Nothing older in it: it began after these updates (or is empty), so it never needs telling.
    for (const update of open) if (!before.has(update.id) && !told.has(update.id)) known.add(update.id);
    return open.filter((update) => before.has(update.id) && !told.has(update.id));
  };

  return {
    news,
    noteText,
    /** Of `updates`, those `root` (as this computer holds it) hasn't been told and didn't begin after. */
    untoldIn: (root: Conversation, updates: readonly AppliedStellaUpdate[], context: Context) => untold(root, updates, context),
    /** The notes `root` gets with the input it takes now (each update once). */
    async forInput(root: Conversation, context: Context): Promise<string[]> {
      const updates = await news();
      if (updates.length === 0) return [];
      const due = await untold(root, updates, context);
      if (due.length === 0) return [];
      const given = giving.get(root) ?? new Map<string, number>();
      giving.set(root, given);
      for (const update of due) given.set(update.id, performance.now());
      return await Promise.all(due.map(noteText));
    },
  };
};