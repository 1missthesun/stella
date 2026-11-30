// A computer's own owner store (no account; `@stella/owner-store/local`) is reached on this computer
// over loopback HTTP with a bearer token: the desktop host writes where, private to this user, in
// `<Stella data dir>/local-owner/endpoint.json`, and the runtime reads it there.

export const LOCAL_OWNER_DIR = "local-owner";
export const LOCAL_OWNER_ENDPOINT_FILE = "endpoint.json";

export type LocalOwnerEndpoint = {
  /** `http://127.0.0.1:<port>`: a backend base URL (`/api/rpc/<name>`, `/owners/me/live`). */
  baseUrl: string;
  token: string;
  pid: number;
};

export const parseLocalOwnerEndpoint = (value: unknown): LocalOwnerEndpoint | null => {
  if (!value || typeof value !== "object") return null;
  const { baseUrl, token, pid } = value as Record<string, unknown>;
  if (typeof baseUrl !== "string" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl)) return null;
  if (typeof token !== "string" || token.length < 32) return null;
  return { baseUrl, token, pid: typeof pid === "number" ? pid : 0 };
};
