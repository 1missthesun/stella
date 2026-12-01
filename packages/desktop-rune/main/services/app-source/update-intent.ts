import { promises as fs } from "node:fs";
import path from "node:path";

export type Wanted =
  | {
      kind: "version";
      version: string;
      from: { deviceId: string; device: string } | null;
      at: number;
      task?: true;
      auto?: true;
      /** The published tip this computer followed when another computer's request came in. */
      upstream?: string | null;
    }
  | { kind: "draft"; name: string; at: number };

export type Arrived = {
  sha: string;
  /** The published version that arrived, or none for a change from another of the account's computers. */
  version?: string;
  from: string | null;
  /** That change's subject. */
  change?: string;
  at: number;
  revert?: string;
};

/**
 * Update pressed here, owed to the account until it acknowledges, so the other computers get it too. Sent only under
 * `owner` (the signed-in account's subject when it was pressed); an entry without one is never sent.
 */
export type Announce = { version: string; at: number; owner: string };

export type UpdateIntent = {
  wanted: Wanted[];
  arrived: Arrived | null;
  handled: string[];
  /**
   * Versions an automatic update is done with: it went in, went to a merge task, or was refused for good. A temporary
   * failure isn't recorded (it is tried again with backoff). Saved as `autoDone`: the `autoTried` list older desktops
   * saved also held versions that only failed for a while, so it isn't read, and none of those stays blocked.
   */
  autoDone: string[];
  /** This computer's copy of the account's automatic-updates switch (its own while signed out). */
  autoUpdate: boolean;
  announce: Announce | null;
};

const FILE = "stella-update-intent.json";
export const WANTED_MAX_AGE_MS = 24 * 60 * 60_000;
const HANDLED_KEEP = 50;
const AUTO_DONE_KEEP = 20;
const ANNOUNCE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

const isAnnounce = (value: unknown): value is Announce => {
  const entry = value as Partial<Announce> | null;
  return Boolean(
    entry &&
      typeof entry.version === "string" &&
      /^[0-9a-f]{40,64}$/.test(entry.version) &&
      typeof entry.at === "number" &&
      typeof entry.owner === "string" &&
      entry.owner !== "",
  );
};

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

const isWanted = (value: unknown): value is Wanted => {
  const entry = value as Partial<Wanted> | null;
  if (!entry || typeof entry.at !== "number") return false;
  if (entry.kind === "version") return typeof (entry as { version?: unknown }).version === "string";
  return entry.kind === "draft" && typeof (entry as { name?: unknown }).name === "string";
};

export const readIntent = async (commonDir: string): Promise<UpdateIntent> => {
  try {
    const value = JSON.parse(await fs.readFile(path.join(commonDir, FILE), "utf8")) as Partial<UpdateIntent>;
    const now = Date.now();
    return {
      wanted: Array.isArray(value.wanted)
        ? value.wanted.filter(isWanted).filter((entry) => now - entry.at < WANTED_MAX_AGE_MS)
        : [],
      arrived:
        value.arrived && typeof value.arrived.sha === "string" && typeof value.arrived.at === "number"
          ? value.arrived
          : null,
      handled: strings(value.handled),
      autoDone: strings(value.autoDone),
      autoUpdate: value.autoUpdate !== false,
      announce: isAnnounce(value.announce) && now - value.announce.at < ANNOUNCE_MAX_AGE_MS ? value.announce : null,
    };
  } catch {
    return { wanted: [], arrived: null, handled: [], autoDone: [], autoUpdate: true, announce: null };
  }
};

export const writeIntent = async (commonDir: string, intent: UpdateIntent) => {
  const file = path.join(commonDir, FILE);
  const kept: UpdateIntent = {
    ...intent,
    handled: intent.handled.slice(-HANDLED_KEEP),
    autoDone: intent.autoDone.slice(-AUTO_DONE_KEEP),
  };
  const staging = `${file}.${process.pid}.tmp`;
  await fs.writeFile(staging, JSON.stringify(kept));
  await fs.rename(staging, file);
};
