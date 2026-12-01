export type PublicJwks = { keys: Array<Record<string, unknown>> };

export type AuthKeysRpc = {
  publicJwks(): Promise<PublicJwks>;
};
