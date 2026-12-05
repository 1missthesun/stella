import { serverNow } from "@stella/contracts/server-clock";
import path from "path";
import {
  CHATGPT_UNUSABLE_REFRESH_CODES,
  ChatGptError,
  createChatGptHostId,
  hasChatGptPlanUsage,
  isChatGptHostId,
  type ChatGptProfileSummary,
  type ChatGptProfilesState,
  type ChatGptRegistration,
} from "@stella/contracts/chatgpt-siwc";
import {
  refreshChatGptTokens,
  revokeChatGptRefreshToken,
} from "@stella/contracts/chatgpt-siwc-flows";
import type { ChatGptSavedRegistration } from "@stella/contracts/chatgpt-siwc";
import { protectValue, readProtectedValue } from "../shared/protected-storage.js";
import { readPrivateJsonFileSync, writePrivateFileSync } from "../shared/private-fs.js";
import { withFileMutex } from "../shared/file-mutex.js";
import { sleep } from "../shared/effect-timers.js";

const PROFILES_FILE = "chatgpt_profiles.json";
const SECRET_SCOPE = "chatgpt-profile";
const REFRESH_WINDOW_MS = 5 * 60_000;
const EXPIRY_MARGIN_MS = 60_000;

type StoredProfile = {
  id: string;
  label: string;
  clientId: string;
  subject?: string;
  email?: string;
  name?: string;
  status: ChatGptProfileSummary["status"];
  planUsage: boolean;
  secretsProtected?: string;
  createdAt: number;
  updatedAt: number;
};

type ProfileSecrets = {
  access: string;
  refresh: string;
  idToken: string;
  expiresAt: number;
  earliestRefreshAt?: number;
  scopes: string[];
};

type ProfilesFile = {
  version: 1;
  hostId: string;
  activeProfileId?: string;
  profiles: StoredProfile[];
};

const filePath = (stellaAppDir: string) => path.join(stellaAppDir, PROFILES_FILE);

const readFile = (stellaAppDir: string): ProfilesFile => {
  // A file that can't be read right now (another program holding it, a disk error) is not an empty one: writing a
  // fresh file over it would sign every ChatGPT account out of this computer, so that error goes to the caller.
  const read = readPrivateJsonFileSync(filePath(stellaAppDir));
  const parsed = (read.kind === "ok" ? read.value : read.kind === "damaged" ? read.recovered : undefined) as
    | ProfilesFile
    | undefined;
  if (parsed?.version === 1 && isChatGptHostId(parsed.hostId) && Array.isArray(parsed.profiles)) {
    return {
      version: 1,
      hostId: parsed.hostId,
      ...(parsed.activeProfileId ? { activeProfileId: parsed.activeProfileId } : {}),
      profiles: parsed.profiles,
    };
  }
  const fresh: ProfilesFile = {
    version: 1,
    hostId: createChatGptHostId(),
    profiles: [],
  };
  writeFile(stellaAppDir, fresh);
  return fresh;
};
const writeFile = (stellaAppDir: string, file: ProfilesFile): void => {
  const target = filePath(stellaAppDir);
  writePrivateFileSync(target, JSON.stringify(file, null, 2));
};

const secretScope = (profileId: string) => `${SECRET_SCOPE}:${profileId}`;

const readSecretsOf = (
  profile: StoredProfile,
): { secrets: ProfileSecrets } | { problem: "undecryptable" | "unavailable" | "none" } => {
  if (!profile.secretsProtected) return { problem: "none" };
  const read = readProtectedValue(secretScope(profile.id), profile.secretsProtected);
  if (!read.ok) return { problem: read.reason };
  try {
    const parsed = JSON.parse(read.value) as ProfileSecrets;
    return parsed && typeof parsed.access === "string" && typeof parsed.refresh === "string"
      ? { secrets: parsed }
      : { problem: "undecryptable" };
  } catch {
    return { problem: "undecryptable" };
  }
};

const readSecrets = (profile: StoredProfile): ProfileSecrets | null => {
  const read = readSecretsOf(profile);
  return "secrets" in read ? read.secrets : null;
};
const protectSecrets = (profileId: string, secrets: ProfileSecrets): string =>
  protectValue(secretScope(profileId), JSON.stringify(secrets));

const isServable = (profile: StoredProfile): boolean =>
  profile.status === "signed_in" && profile.planUsage && Boolean(profile.secretsProtected);

const activeProfile = (file: ProfilesFile): StoredProfile | undefined => {
  const servable = file.profiles.filter(isServable);
  return servable.find((profile) => profile.id === file.activeProfileId) ?? servable[0];
};

const summary = (file: ProfilesFile, profile: StoredProfile): ChatGptProfileSummary => ({
  id: profile.id,
  label: profile.label,
  clientId: profile.clientId,
  ...(profile.email ? { email: profile.email } : {}),
  ...(profile.name ? { name: profile.name } : {}),
  active: activeProfile(file)?.id === profile.id,
  status: profile.status,
  planUsage: profile.planUsage,
  updatedAt: profile.updatedAt,
});

export const getChatGptHostId = (stellaAppDir: string): string => readFile(stellaAppDir).hostId;

export const listChatGptProfiles = (stellaAppDir: string): ChatGptProfilesState => {
  const file = readFile(stellaAppDir);
  return { profiles: file.profiles.map((profile) => summary(file, profile)) };
};

export const hasUsableChatGptProfile = (stellaAppDir: string): boolean => {
  try {
    return Boolean(activeProfile(readFile(stellaAppDir)));
  } catch (error) {
    console.warn("[chatgpt] Couldn't read the saved ChatGPT sign-ins.", error);
    return false;
  }
};

const findProfile = (file: ProfilesFile, profileId: string): StoredProfile => {
  const profile = file.profiles.find((entry) => entry.id === profileId);
  if (!profile) throw new Error("That ChatGPT account isn't saved on this computer anymore.");
  return profile;
};

export const savedChatGptRegistration = (
  stellaAppDir: string,
  profileId: string,
): ChatGptSavedRegistration => {
  const profile = findProfile(readFile(stellaAppDir), profileId);
  const idToken = readSecrets(profile)?.idToken;
  return {
    clientId: profile.clientId,
    ...(profile.subject ? { subject: profile.subject } : {}),
    ...(idToken && profile.status !== "signed_out" ? { idTokenHint: idToken } : {}),
    ...(profile.email ? { email: profile.email } : {}),
  };
};

export const chatGptProfileIdForClient = (stellaAppDir: string, clientId: string): string | null =>
  readFile(stellaAppDir).profiles.find((profile) => profile.clientId === clientId)?.id ?? null;

export const beginChatGptRegistration = (stellaAppDir: string, clientId: string): string => {
  const file = readFile(stellaAppDir);
  const existing = file.profiles.find((profile) => profile.clientId === clientId);
  if (existing) return existing.id;
  const now = Date.now();
  const id = crypto.randomUUID().replaceAll("-", "");
  file.profiles.push({
    id,
    label: "ChatGPT",
    clientId,
    status: "reauth_required",
    planUsage: false,
    createdAt: now,
    updatedAt: now,
  });
  writeFile(stellaAppDir, file);
  return id;
};

export const saveChatGptRegistration = (
  stellaAppDir: string,
  registration: ChatGptRegistration,
): ChatGptProfileSummary => {
  const file = readFile(stellaAppDir);
  const now = Date.now();
  let profile = file.profiles.find((entry) => entry.clientId === registration.clientId);
  if (!profile) {
    profile = {
      id: crypto.randomUUID().replaceAll("-", ""),
      label: "ChatGPT",
      clientId: registration.clientId,
      status: "signed_in",
      planUsage: false,
      createdAt: now,
      updatedAt: now,
    };
    file.profiles.push(profile);
  }
  profile.subject = registration.subject;
  profile.label = registration.email ?? registration.name ?? "ChatGPT";
  if (registration.email) profile.email = registration.email;
  if (registration.name) profile.name = registration.name;
  profile.status = "signed_in";
  profile.planUsage = registration.planUsage;
  profile.secretsProtected = protectSecrets(profile.id, {
    access: registration.tokens.access,
    refresh: registration.tokens.refresh,
    idToken: registration.idToken,
    expiresAt: registration.tokens.expiresAt,
    ...(registration.tokens.earliestRefreshAt !== undefined
      ? { earliestRefreshAt: registration.tokens.earliestRefreshAt }
      : {}),
    scopes: registration.tokens.scopes,
  });
  profile.updatedAt = now;
  if (registration.planUsage) file.activeProfileId = profile.id;
  writeFile(stellaAppDir, file);
  return summary(file, profile);
};

export const setActiveChatGptProfile = (stellaAppDir: string, profileId: string): void => {
  const file = readFile(stellaAppDir);
  const profile = findProfile(file, profileId);
  if (!isServable(profile)) throw new Error("Sign in to this ChatGPT account first.");
  file.activeProfileId = profile.id;
  writeFile(stellaAppDir, file);
};

const dropSecrets = (
  stellaAppDir: string,
  profileId: string,
  status: "signed_out" | "reauth_required",
  onlyIf?: string,
): void => {
  const file = readFile(stellaAppDir);
  const profile = file.profiles.find((entry) => entry.id === profileId);
  if (!profile || (onlyIf !== undefined && profile.secretsProtected !== onlyIf)) return;
  delete profile.secretsProtected;
  profile.status = status;
  profile.updatedAt = Date.now();
  writeFile(stellaAppDir, file);
};

export const signOutChatGptProfile = async (
  stellaAppDir: string,
  profileId: string,
): Promise<{ revoked: boolean }> => {
  const profile = findProfile(readFile(stellaAppDir), profileId);
  const secrets = readSecrets(profile);
  const revoked = secrets
    ? await revokeChatGptRefreshToken({ clientId: profile.clientId, refreshToken: secrets.refresh })
    : true;
  dropSecrets(stellaAppDir, profileId, "signed_out");
  return { revoked };
};

export const removeChatGptProfile = async (
  stellaAppDir: string,
  profileId: string,
): Promise<{ revoked: boolean }> => {
  const result = await signOutChatGptProfile(stellaAppDir, profileId);
  const file = readFile(stellaAppDir);
  file.profiles = file.profiles.filter((profile) => profile.id !== profileId);
  if (file.activeProfileId === profileId) delete file.activeProfileId;
  writeFile(stellaAppDir, file);
  return result;
};

const refreshing = new Map<string, Promise<string | null>>();
/** Renewed sign-ins this process holds when writing them to disk failed: OpenAI has already replaced the old ones. */
const renewedHere = new Map<string, ProfileSecrets>();
const RETRY_RENEWAL_MS = 1_500;

const lockPath = (stellaAppDir: string) => path.join(stellaAppDir, `${PROFILES_FILE}.lock`);

const transient = (error: unknown): boolean =>
  !(error instanceof ChatGptError) || error.retryable || (error.status !== undefined && error.status >= 500);

const unusableRefresh = (error: unknown): boolean =>
  error instanceof ChatGptError &&
  (CHATGPT_UNUSABLE_REFRESH_CODES.has(error.code) || error.code === "invalid_client" || error.code === "account_mismatch");

/** The saved sign-in, or the newer one this process renewed but couldn't write. */
const currentSecrets = (
  profile: StoredProfile,
): { secrets: ProfileSecrets } | { problem: "undecryptable" | "unavailable" | "none" } => {
  const read = readSecretsOf(profile);
  const held = renewedHere.get(profile.id);
  if ("secrets" in read) {
    if (held && held.expiresAt > read.secrets.expiresAt) return { secrets: held };
    if (held) renewedHere.delete(profile.id);
    return read;
  }
  return held ? { secrets: held } : read;
};

/**
 * Saves a renewed sign-in over the one it renewed (`basedOn`), held in memory meanwhile in case the write fails.
 * False when the saved sign-in changed in the meantime (signed out, or signed in again), which then stands.
 */
const saveRenewed = (
  stellaAppDir: string,
  profileId: string,
  basedOn: string | undefined,
  secrets: ProfileSecrets,
  scopes: string[],
): boolean => {
  renewedHere.set(profileId, secrets);
  try {
    const latest = readFile(stellaAppDir);
    const current = latest.profiles.find((entry) => entry.id === profileId);
    if (!current || current.secretsProtected !== basedOn) {
      renewedHere.delete(profileId);
      return false;
    }
    current.secretsProtected = protectSecrets(profileId, secrets);
    current.status = "signed_in";
    current.planUsage = hasChatGptPlanUsage(scopes);
    current.updatedAt = Date.now();
    writeFile(stellaAppDir, latest);
    renewedHere.delete(profileId);
  } catch (error) {
    console.warn("[chatgpt] Couldn't save the renewed ChatGPT sign-in; this Stella keeps using it.", error);
  }
  return true;
};

const needsRenewal = (secrets: ProfileSecrets, now: number) => {
  const usable = secrets.expiresAt - EXPIRY_MARGIN_MS > now;
  const due =
    secrets.expiresAt - REFRESH_WINDOW_MS <= now &&
    (secrets.earliestRefreshAt === undefined || secrets.earliestRefreshAt <= now || !usable);
  return { usable, due };
};

/**
 * Renews the active sign-in under a lock every Stella process on this computer shares (OpenAI rotates the refresh
 * token on each renewal, so two renewals of one token must never race), re-reading it first: another process may
 * already have renewed it. The renewed tokens are kept even when writing them fails, since the old ones are spent.
 */
const renew = async (
  stellaAppDir: string,
  profileId: string,
  refused: string | undefined,
): Promise<string | null> =>
  await withFileMutex(lockPath(stellaAppDir), async () => {
    const profile = readFile(stellaAppDir).profiles.find((entry) => entry.id === profileId);
    if (!profile || !isServable(profile)) return null;
    const read = currentSecrets(profile);
    if (!("secrets" in read)) return null;
    const secrets = read.secrets;
    const { usable, due } = needsRenewal(secrets, serverNow());
    // Renewed meanwhile (here or in another process): use that, unless it's the token ChatGPT just refused.
    if (usable && !due && secrets.access !== refused) return secrets.access;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const tokens = await refreshChatGptTokens({
          clientId: profile.clientId,
          refreshToken: secrets.refresh,
          scopes: secrets.scopes,
          subject: profile.subject ?? "",
        });
        const renewed: ProfileSecrets = {
          access: tokens.access,
          refresh: tokens.refresh,
          idToken: tokens.idToken ?? secrets.idToken,
          expiresAt: tokens.expiresAt,
          ...(tokens.earliestRefreshAt !== undefined ? { earliestRefreshAt: tokens.earliestRefreshAt } : {}),
          scopes: tokens.scopes,
        };
        const kept = saveRenewed(stellaAppDir, profile.id, profile.secretsProtected, renewed, tokens.scopes);
        return kept && hasChatGptPlanUsage(tokens.scopes) ? tokens.access : null;
      } catch (error) {
        if (unusableRefresh(error)) {
          renewedHere.delete(profile.id);
          dropSecrets(stellaAppDir, profile.id, "reauth_required", profile.secretsProtected);
          return null;
        }
        if (attempt < 2 && transient(error)) {
          await sleep(RETRY_RENEWAL_MS);
          continue;
        }
        console.warn("[chatgpt] Couldn't renew the ChatGPT sign-in.", error instanceof Error ? error.message : error);
        return usable && refused === undefined ? secrets.access : null;
      }
    }
  });

/**
 * The active ChatGPT sign-in's access token, renewed when it is due, or null when there is none to use.
 * `forceRefresh` renews even an unexpired token, for a request ChatGPT refused with it (`refused`, when known).
 */
export const getChatGptAccessToken = async (
  stellaAppDir: string,
  options: { forceRefresh?: boolean; refused?: string } = {},
): Promise<string | null> => {
  let profile: StoredProfile | undefined;
  try {
    profile = activeProfile(readFile(stellaAppDir));
  } catch (error) {
    console.warn("[chatgpt] Couldn't read the saved ChatGPT sign-ins.", error);
    return null;
  }
  if (!profile) return null;
  const read = currentSecrets(profile);
  if (!("secrets" in read)) {
    // Saved with a key this computer no longer has: the sign-in can't come back, so ask for a new one.
    if (read.problem === "undecryptable") dropSecrets(stellaAppDir, profile.id, "reauth_required", profile.secretsProtected);
    return null;
  }
  const { usable, due } = needsRenewal(read.secrets, serverNow());
  if (usable && !due && !options.forceRefresh) return read.secrets.access;
  const refused = options.forceRefresh ? (options.refused ?? read.secrets.access) : undefined;
  const key = `${profile.id}:${refused ?? ""}`;
  const pending = refreshing.get(key);
  if (pending) return await pending;
  const run = renew(stellaAppDir, profile.id, refused)
    .catch((error: unknown) => {
      console.warn("[chatgpt] ChatGPT sign-in renewal failed.", error instanceof Error ? error.message : error);
      return usable && !options.forceRefresh ? read.secrets.access : null;
    })
    .finally(() => refreshing.delete(key));
  refreshing.set(key, run);
  return await run;
};

/**
 * This computer's ChatGPT sign-in, read without changing anything: "ended" when one was saved but has to be
 * signed in again (ChatGPT refused its renewal, or it can't be read here anymore).
 */
export const chatGptSignInState = (stellaAppDir: string): "signed_in" | "ended" | "none" => {
  try {
    const read = readPrivateJsonFileSync(filePath(stellaAppDir));
    const file = (read.kind === "ok" ? read.value : read.kind === "damaged" ? read.recovered : undefined) as
      | Partial<ProfilesFile>
      | undefined;
    const profiles = Array.isArray(file?.profiles) ? file.profiles : [];
    if (profiles.some(isServable)) return "signed_in";
    return profiles.some((profile) => profile.status === "reauth_required" && profile.planUsage !== false)
      ? "ended"
      : "none";
  } catch {
    return "none";
  }
};