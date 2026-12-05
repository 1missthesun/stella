export const STELLA_LAUNCHER_ENV = "STELLA_LAUNCHER";
export const STELLA_DEV_HARNESS_ENV = "STELLA_DEV_HARNESS";

export type AppInstall = "product" | "harness" | "checkout";

export type AppIdentityOptions = {
  env?: NodeJS.ProcessEnv;
  isPackaged?: boolean;
};

export const resolveAppInstall = (
  options: AppIdentityOptions = {},
): AppInstall => {
  const env = options.env ?? process.env;
  if (options.isPackaged) return "product";
  if (env[STELLA_DEV_HARNESS_ENV]?.trim() === "1") return "harness";
  return env[STELLA_LAUNCHER_ENV]?.trim() === "1" ? "product" : "checkout";
};

export const isInstalledProduct = (options: AppIdentityOptions = {}): boolean =>
  resolveAppInstall(options) === "product";

export const isDevHarness = (options: AppIdentityOptions = {}): boolean =>
  resolveAppInstall(options) === "harness";

/**
 * A draft copy: a task's draft of Stella running as a Stella of its own (packages/desktop-rune/scripts/session.ts).
 * It is never signed in; its AI is lent by the Stella that started it (contracts/lent-ai.ts).
 */
export const isDraftCopy = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.STELLA_DRAFT_COPY?.trim() === "1";

export const DRAFT_COPY_SIGN_IN_REFUSED =
  "This draft copy of Stella can't sign in. It runs on the AI of the Stella that started it.";
