export const CLAUDE_KEEPER_DIRECTORY = "/home/stella-host-state/claude-keepers";

export const CLAUDE_KEEPER_IDLE_MS = 120_000;

export type ClaudeKeeperState = {
  mac: string;
  /** The Claude account the process runs as (its token is pushed each turn). */
  credentials: string;
  files: string;
  /**
   * The session folder itself: the process sees it through a bind mount made
   * when it started, so a folder replaced since (even with the same contents)
   * is one it can no longer see.
   */
  folders: string;
};

export type ClaudeKeeperSpawn = {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  /** Written to the new process's descriptor 3 (its Claude access token), then closed. */
  token?: string;
};

export type ClaudeKeeperRequest =
  | {
      t: "attach";
      key: string;
      reusable: boolean;
      state: ClaudeKeeperState | null;
      spawn: ClaudeKeeperSpawn;
    }
  | { t: "write"; data: string }
  | { t: "park"; stateRoot: string }
  | { t: "release"; state: ClaudeKeeperState }
  | { t: "kill" };

export type ClaudeKeeperFreshReason =
  | "none"
  | "unreusable"
  | "key"
  | "state"
  | "exited";

export type ClaudeKeeperEvent =
  | {
      t: "attached";
      reused: boolean;
      fresh: ClaudeKeeperFreshReason;
      differs?: string[];
    }
  | { t: "line"; line: string }
  | { t: "exit"; code: number | null; signal: string | null; stderr: string }
  | { t: "parked" }
  | { t: "released" }
  | { t: "error"; message: string };
