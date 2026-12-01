export type AppSourceRemote = {
  remote: string;
  token: string;
  expiresAt: number;
};

export type AppSourceUpdate = {
  version: string;
  preparer: { deviceId: string; device: string; base: string; at: number } | null;
  result: { sha: string; base: string; deviceId: string; device: string } | null;
  unresolved: string[] | null;
  /** The last Update pressed on any of the account's computers: every computer takes that version. */
  apply: {
    deviceId: string;
    device: string;
    at: number;
  } | null;
  updatedAt: number;
};

export const UPDATE_RESULT_TAG_PREFIX = "stella-update/";

export const updateResultTag = (version: string) =>
  `${UPDATE_RESULT_TAG_PREFIX}${version}`;

export const UPDATE_PREPARER_STALE_MS = 90 * 60_000;

export type AppSourceForkRemote = AppSourceRemote & { name: string; defaultBranch: string };

export type AppSourceCalls = {
  /** The owner's fork (made now if there is none) with a write token, and published Stella with a read token. */
  "appSource.access": {
    args: Record<string, never>;
    result: {
      fork: AppSourceForkRemote;
      upstream: AppSourceRemote;
    };
  };
  /** As appSource.access, but never makes a fork: `fork` is null until a device has changes of its own to push. */
  "appSource.remotes": {
    args: Record<string, never>;
    result: {
      fork: AppSourceForkRemote | null;
      upstream: AppSourceRemote;
    };
  };
  "appSource.webRenderer": {
    args: Record<string, never>;
    result: { path: string } | null;
  };
  "appSource.forkPushed": {
    args: { tip: string };
    result: { pushedAt: number };
  };
  "appSource.claimUpdate": {
    args: { version: string; deviceId: string; device: string; base: string };
    result: { update: AppSourceUpdate };
  };
  "appSource.updatePrepared": {
    args: {
      version: string;
      deviceId: string;
      device: string;
      base: string;
      result: string | null;
      unresolved?: string[];
    };
    result: { update: AppSourceUpdate };
  };
  /** Update was pressed on one computer: every computer on the account takes `version`. */
  "appSource.applyUpdate": {
    /** `targets` is always null (every computer): backends from before one-account-one-Stella require the field. */
    args: { version: string; deviceId: string; device: string; targets?: null };
    result: { update: AppSourceUpdate };
  };
  /** Whether the account's computers take new versions by themselves. */
  "appSource.setAutoUpdate": {
    args: { on: boolean };
    result: { autoUpdate: boolean };
  };
};

export type AppSourceViews = {
  "appSource.fork": {
    args: Record<string, never>;
    result: { tip: string | null; pushedAt: number | null };
  };
  "appSource.update": {
    args: Record<string, never>;
    /** `autoUpdate` is null until someone on the account sets it (on by default). */
    result: { update: AppSourceUpdate | null; autoUpdate: boolean | null };
  };
};

export const APP_SOURCE_RELEASES_PATH = "/api/app-source/releases";

/**
 * `version` is main's tip (what every older desktop reads); `versions` has each published branch's tip
 * (app-source-channel.ts), from the channel split on.
 */
export type AppSourceReleaseFrame = {
  t: "published";
  version: string | null;
  versions?: { main: string | null; rune?: string | null };
};

export const WEB_RENDERER_UPLOAD_PREFIX = "/api/app-source/web-renderer/";
