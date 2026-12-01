import path from "node:path";
import { withFileMutex } from "@stella/node-shared/shared/file-mutex.js";
import { readPrivateJsonValueSync, writePrivateFile } from "@stella/node-shared/shared/private-fs.js";

import type { ApiConnectorConfig, ConnectorCommandConfig } from "./types.js";

const readJson = async <T = unknown>(filePath: string): Promise<T | null> => {
  try {
    return (readPrivateJsonValueSync(filePath) as T | undefined) ?? null;
  } catch {
    return null;
  }
};

export const getConnectorStateRoot = (stellaAppDir: string) =>
  path.join(stellaAppDir, "connectors");

export const getConfiguredCommandsPath = (stellaAppDir: string) =>
  path.join(getConnectorStateRoot(stellaAppDir), "commands.json");

export const getConfiguredApiConnectorsPath = (stellaAppDir: string) =>
  path.join(getConnectorStateRoot(stellaAppDir), "api-connectors.json");

export const listConfiguredConnectorCommands = async (
  stellaAppDir: string,
): Promise<ConnectorCommandConfig[]> => {
  const configured = await readJson<{ commands?: ConnectorCommandConfig[] }>(
    getConfiguredCommandsPath(stellaAppDir),
  );
  return Array.isArray(configured?.commands) ? configured.commands : [];
};

export const saveConfiguredConnectorCommands = async (
  stellaAppDir: string,
  commands: ConnectorCommandConfig[],
) => {
  const filePath = getConfiguredCommandsPath(stellaAppDir);
  await writePrivateFile(filePath, `${JSON.stringify({ commands }, null, 2)}\n`);
};

export const listConfiguredApiConnectors = async (
  stellaAppDir: string,
): Promise<ApiConnectorConfig[]> => {
  const configured = await readJson<{ apis?: ApiConnectorConfig[] }>(
    getConfiguredApiConnectorsPath(stellaAppDir),
  );
  return Array.isArray(configured?.apis) ? configured.apis : [];
};

export const saveConfiguredApiConnectors = async (
  stellaAppDir: string,
  apis: ApiConnectorConfig[],
) => {
  const filePath = getConfiguredApiConnectorsPath(stellaAppDir);
  await writePrivateFile(filePath, `${JSON.stringify({ apis }, null, 2)}\n`);
};

const withConnectorConfigLock = <T>(stellaAppDir: string, run: () => Promise<T>) =>
  withFileMutex(path.join(getConnectorStateRoot(stellaAppDir), "config.lock"), run);

export const updateConfiguredConnectorCommands = (
  stellaAppDir: string,
  edit: (commands: ConnectorCommandConfig[]) => ConnectorCommandConfig[],
) =>
  withConnectorConfigLock(stellaAppDir, async () => {
    const next = edit(await listConfiguredConnectorCommands(stellaAppDir));
    await saveConfiguredConnectorCommands(stellaAppDir, next);
    return next;
  });

const claimedTokenKeys = new Map<string, Map<string, number>>();

/**
 * Marks `tokenKey` as owned by a connector that is being added and is not in
 * the configuration yet, so a removal meanwhile keeps its credential.
 */
export const claimConnectorTokenKey = (stellaAppDir: string, tokenKey?: string) => {
  if (!tokenKey) return () => undefined;
  const claims = claimedTokenKeys.get(stellaAppDir) ?? new Map<string, number>();
  claimedTokenKeys.set(stellaAppDir, claims);
  claims.set(tokenKey, (claims.get(tokenKey) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (claims.get(tokenKey) ?? 1) - 1;
    if (count > 0) claims.set(tokenKey, count);
    else claims.delete(tokenKey);
    if (claims.size === 0) claimedTokenKeys.delete(stellaAppDir);
  };
};

const SECRET_PLACEHOLDER = /\$\{([a-zA-Z0-9_.-]+)\}/gu;

const referencedTokenKeys = (
  stellaAppDir: string,
  commands: ConnectorCommandConfig[],
  apis: ApiConnectorConfig[],
) => {
  const keys = new Set(claimedTokenKeys.get(stellaAppDir)?.keys() ?? []);
  for (const entry of [...commands, ...apis]) {
    if (entry.auth?.tokenKey) keys.add(entry.auth.tokenKey);
  }
  for (const command of commands) {
    for (const value of Object.values(command.env ?? {})) {
      for (const match of value.matchAll(SECRET_PLACEHOLDER)) keys.add(match[1]!);
    }
  }
  return keys;
};

/**
 * Removes connector `id` and hands `releaseTokenKeys` the credential keys no
 * remaining connector still uses, all under the configuration lock so no add
 * or remove lands between the reference check and the release.
 */
export const removeConfiguredConnector = (
  stellaAppDir: string,
  id: string,
  releaseTokenKeys: (tokenKeys: string[]) => Promise<void>,
): Promise<{
  removedCommands: ConnectorCommandConfig[];
  removedApis: ApiConnectorConfig[];
  tokenKeys: string[];
}> =>
  withConnectorConfigLock(stellaAppDir, async () => {
    const [commands, apis] = await Promise.all([
      listConfiguredConnectorCommands(stellaAppDir),
      listConfiguredApiConnectors(stellaAppDir),
    ]);
    const removedCommands = commands.filter((command) => command.id === id);
    const removedApis = apis.filter((api) => api.id === id);
    if (removedCommands.length === 0 && removedApis.length === 0) {
      return { removedCommands, removedApis, tokenKeys: [] };
    }
    const remainingCommands = commands.filter((command) => command.id !== id);
    const remainingApis = apis.filter((api) => api.id !== id);
    await Promise.all([
      removedCommands.length > 0
        ? saveConfiguredConnectorCommands(stellaAppDir, remainingCommands)
        : Promise.resolve(),
      removedApis.length > 0
        ? saveConfiguredApiConnectors(stellaAppDir, remainingApis)
        : Promise.resolve(),
    ]);
    const stillUsed = referencedTokenKeys(stellaAppDir, remainingCommands, remainingApis);
    const tokenKeys = [
      ...new Set(
        [...removedCommands, ...removedApis]
          .map((entry) => entry.auth?.tokenKey)
          .filter((key): key is string => Boolean(key) && !stillUsed.has(key!)),
      ),
    ];
    if (tokenKeys.length > 0) await releaseTokenKeys(tokenKeys);
    return { removedCommands, removedApis, tokenKeys };
  });
