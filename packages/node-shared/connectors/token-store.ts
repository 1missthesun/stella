import { promises as fs } from "node:fs";
import path from "node:path";

import {
  deleteProtectedValue,
  protectValue,
  unprotectValue,
} from "../shared/protected-storage.js";
import { withFileMutex } from "../shared/file-mutex.js";
import { writePrivateFile } from "../shared/private-fs.js";

type TokenStore = {
  version: 2;
  tokens: Record<string, StoredConnectorTokenRecord>;
  revision?: number;
  revisions?: Record<string, number>;
};

type StoredConnectorTokenRecord = {
  valueProtected: string;
  expiresAt?: number;
  clientId?: string;
  tokenEndpoint?: string;
  resourceUrl?: string;
  scopes?: string[];
};

export type ConnectorTokenPayload = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  clientId?: string;
  tokenEndpoint?: string;
  tokenExchange?: {
    type: "backend";
    endpoint: string;
    provider: string;
  };
  resourceUrl?: string;
  scopes?: string[];
};

export type StoredConnectorToken = {
  payload: ConnectorTokenPayload | null;
  revision: number;
};

export type ConnectorTokenSaveResult = StoredConnectorToken & { committed: boolean };

const CONNECTOR_TOKEN_SCOPE_PREFIX = "connector-token";

const tokenFile = (stellaAppDir: string) =>
  path.join(stellaAppDir, "connectors", ".credentials.json");

const credentialScope = (tokenKey: string) =>
  `${CONNECTOR_TOKEN_SCOPE_PREFIX}:${tokenKey.trim().toLowerCase()}`;

const emptyStore = (): TokenStore => ({ version: 2, tokens: {} });

const isTokenStore = (value: unknown): value is TokenStore =>
  Boolean(
    value &&
      typeof value === "object" &&
      (value as TokenStore).version === 2 &&
      (value as TokenStore).tokens &&
      typeof (value as TokenStore).tokens === "object",
  );

const parseTokenStore = (raw: string): TokenStore | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isTokenStore(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const readTokenStoreRaw = async (stellaAppDir: string): Promise<string | null> => {
  try {
    return await fs.readFile(tokenFile(stellaAppDir), "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

const withTokenStoreLock = <T>(stellaAppDir: string, run: () => Promise<T>) =>
  withFileMutex(`${tokenFile(stellaAppDir)}.lock`, run);

/** Only while holding the token store lock: it may move an unreadable file aside. */
const readTokenStoreLocked = async (stellaAppDir: string): Promise<TokenStore> => {
  const raw = await readTokenStoreRaw(stellaAppDir);
  if (raw === null) return emptyStore();
  const store = parseTokenStore(raw);
  if (store) return store;
  const file = tokenFile(stellaAppDir);
  const quarantined = `${file}.corrupt-${Date.now()}`;
  await fs.rename(file, quarantined);
  console.warn("[connectors] Moved an unreadable credential store aside.", {
    quarantined: path.basename(quarantined),
    bytes: raw.length,
  });
  return emptyStore();
};

const readTokenStore = async (stellaAppDir: string): Promise<TokenStore> => {
  const raw = await readTokenStoreRaw(stellaAppDir);
  if (raw === null) return emptyStore();
  return (
    parseTokenStore(raw) ??
    (await withTokenStoreLock(stellaAppDir, () => readTokenStoreLocked(stellaAppDir)))
  );
};

/**
 * Every change to the shared index reads, edits and publishes the whole file
 * under one lock, across this process and every other writer of the same
 * Stella data folder, so no writer publishes a copy older than another's.
 */
const updateTokenStore = <T>(
  stellaAppDir: string,
  edit: (store: TokenStore) => { result: T; changed: boolean },
): Promise<T> =>
  withTokenStoreLock(stellaAppDir, async () => {
    const store = await readTokenStoreLocked(stellaAppDir);
    const { result, changed } = edit(store);
    if (changed) {
      await writePrivateFile(
        tokenFile(stellaAppDir),
        `${JSON.stringify(store, null, 2)}\n`,
      );
    }
    return result;
  });

const revisionOf = (store: TokenStore, tokenKey: string) =>
  store.revisions?.[tokenKey] ?? 0;

/**
 * Revisions come from one counter for the whole file and survive deletion, so
 * a key that is removed and stored again never returns to a revision a
 * caller observed before.
 */
const advanceRevision = (store: TokenStore, tokenKey: string) => {
  const revisions = (store.revisions ??= {});
  const next =
    Math.max(store.revision ?? 0, 0, ...Object.values(revisions)) + 1;
  store.revision = next;
  revisions[tokenKey] = next;
  return next;
};

const decodeTokenPayload = (
  tokenKey: string,
  record?: StoredConnectorTokenRecord,
): ConnectorTokenPayload | null => {
  if (!record?.valueProtected) return null;
  try {
    const raw = unprotectValue(credentialScope(tokenKey), record.valueProtected);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ConnectorTokenPayload;
    if (parsed?.accessToken) return parsed;
  } catch {}
  return null;
};

const entryOf = (store: TokenStore, tokenKey: string): StoredConnectorToken => ({
  payload: decodeTokenPayload(tokenKey, store.tokens[tokenKey]),
  revision: revisionOf(store, tokenKey),
});

export const readStoredConnectorTokenEntry = async (
  stellaAppDir: string,
  tokenKey: string,
): Promise<StoredConnectorToken> =>
  entryOf(await readTokenStore(stellaAppDir), tokenKey);

export const readStoredConnectorToken = async (
  stellaAppDir: string,
  tokenKey: string,
): Promise<ConnectorTokenPayload | null> =>
  (await readStoredConnectorTokenEntry(stellaAppDir, tokenKey)).payload;

/**
 * Stores `payload` under `tokenKey`. With `expectedRevision`, it commits only
 * while the key still holds that revision and a row, and otherwise returns
 * what the key holds now without writing.
 */
export const writeStoredConnectorToken = async (
  stellaAppDir: string,
  tokenKey: string,
  payload: ConnectorTokenPayload,
  options: { expectedRevision?: number } = {},
): Promise<ConnectorTokenSaveResult> => {
  const valueProtected = protectValue(credentialScope(tokenKey), JSON.stringify(payload));
  const outcome = await updateTokenStore<{
    saved: ConnectorTokenSaveResult;
    replaced?: string;
  }>(stellaAppDir, (store) => {
    const existing = store.tokens[tokenKey];
    if (
      options.expectedRevision !== undefined &&
      (!existing || revisionOf(store, tokenKey) !== options.expectedRevision)
    ) {
      return {
        result: { saved: { committed: false, ...entryOf(store, tokenKey) } },
        changed: false,
      };
    }
    store.tokens[tokenKey] = {
      valueProtected,
      ...(payload.expiresAt ? { expiresAt: payload.expiresAt } : {}),
      ...(payload.clientId ? { clientId: payload.clientId } : {}),
      ...(payload.tokenEndpoint ? { tokenEndpoint: payload.tokenEndpoint } : {}),
      ...(payload.resourceUrl ? { resourceUrl: payload.resourceUrl } : {}),
      ...(payload.scopes?.length ? { scopes: payload.scopes } : {}),
    };
    const revision = advanceRevision(store, tokenKey);
    return {
      result: {
        saved: { committed: true, payload, revision },
        replaced: existing?.valueProtected,
      },
      changed: true,
    };
  });
  if (outcome.replaced && outcome.replaced !== valueProtected) {
    deleteProtectedValue(credentialScope(tokenKey), outcome.replaced);
  }
  return outcome.saved;
};

export const deleteStoredConnectorTokens = async (
  stellaAppDir: string,
  tokenKeys: Iterable<string | undefined>,
): Promise<void> => {
  const keys = [...new Set([...tokenKeys].filter((key): key is string => Boolean(key)))];
  if (keys.length === 0) return;
  const removed = await updateTokenStore(stellaAppDir, (store) => {
    const dropped: Array<[string, string]> = [];
    for (const key of keys) {
      const existing = store.tokens[key];
      if (!existing) continue;
      dropped.push([key, existing.valueProtected]);
      delete store.tokens[key];
      advanceRevision(store, key);
    }
    return { result: dropped, changed: dropped.length > 0 };
  });
  for (const [key, valueProtected] of removed) {
    deleteProtectedValue(credentialScope(key), valueProtected);
  }
};

export const saveConnectorAccessToken = (
  stellaAppDir: string,
  tokenKey: string,
  accessToken: string,
  expiresAt?: number,
) => writeStoredConnectorToken(stellaAppDir, tokenKey, { accessToken, expiresAt });
