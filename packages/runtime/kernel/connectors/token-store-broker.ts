import type { ConnectorTokenPayload } from "@stella/node-shared/connectors/token-store.js";

/** `revision` is absent only when the store predates revisions. */
export type BrokeredConnectorToken = {
  payload: ConnectorTokenPayload | null;
  revision?: number;
};

export type BrokeredConnectorTokenSave = BrokeredConnectorToken & {
  committed: boolean;
};

export type ConnectorTokenStoreBroker = {
  load: (tokenKey: string) => Promise<BrokeredConnectorToken>;
  save: (
    tokenKey: string,
    payload: ConnectorTokenPayload,
    options?: { expectedRevision?: number },
  ) => Promise<BrokeredConnectorTokenSave>;
  delete: (tokenKeys: string[]) => Promise<void>;
};

let tokenStoreBroker: ConnectorTokenStoreBroker | null = null;

/**
 * Node-mode sidecar CLIs must not touch OS protected storage themselves:
 * macOS binds Electron Safe Storage access to the signed app identity and
 * otherwise presents a login-keychain password dialog that a background CLI
 * cannot service. The desktop installs an in-memory broker before reading any
 * connector credentials so encryption/decryption stays in the desktop host
 * and its configured stable protected-storage owner.
 */
export const setConnectorTokenStoreBroker = (
  broker: ConnectorTokenStoreBroker | null,
) => {
  tokenStoreBroker = broker;
};

export const getConnectorTokenStoreBroker = (): ConnectorTokenStoreBroker | null =>
  tokenStoreBroker;

export const hasConnectorTokenStoreBroker = (): boolean =>
  tokenStoreBroker !== null;
