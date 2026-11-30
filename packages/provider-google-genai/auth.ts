import { processLike, readEnv } from "@stella/provider-http/env.ts";

/**
 * Application Default Credentials for Vertex AI, as google-auth-library resolves them:
 * the `keyFilename` or GOOGLE_APPLICATION_CREDENTIALS file, then gcloud's well-known
 * file, then the GCE metadata server. Service-account keys are exchanged with a signed
 * JWT; gcloud user credentials with their refresh token.
 */

export type GoogleAuthOptions = { keyFilename?: string; scopes?: string | string[]; credentials?: CredentialFile };

type CredentialFile = {
  type?: string;
  client_email?: string;
  private_key?: string;
  private_key_id?: string;
  token_uri?: string;
  client_id?: string;
  client_secret?: string;
  refresh_token?: string;
  quota_project_id?: string;
};

type Token = { accessToken: string; expiresAt: number | null };
type TokenSource = { fetchToken: () => Promise<Token>; quotaProject?: string | undefined };

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const EAGER_REFRESH_MS = 5 * 60 * 1000;
const METADATA_HOST = "http://169.254.169.254";
const METADATA_TOKEN_PATH = "/computeMetadata/v1/instance/service-accounts/default/token";

const base64url = (bytes: Uint8Array | string): string => {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let binary = "";
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const pemToDer = (pem: string): Uint8Array<ArrayBuffer> => {
  const body = pem.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----|\s+/g, "");
  return new Uint8Array(Array.from(atob(body), (char) => char.charCodeAt(0)));
};

const AUTH_LIBRARY_VERSION = "10.6.2";
const RETRIES = 3;
const retryable = (status: number) => (status >= 100 && status < 200) || status === 408 || status === 429 || (status >= 500 && status < 600);

type TokenReply = { access_token?: string; expires_in?: number; error?: unknown; error_description?: string };

/** One OAuth token request as google-auth-library's gaxios transport sends it, with its POST retries. */
const tokenRequest = async (url: string, form: Record<string, string>, accept: boolean): Promise<{ status: number; data: TokenReply }> => {
  const nodeVersion = processLike()?.version?.replace(/^v/, "");
  const headers = new Headers({ "User-Agent": `google-api-nodejs-client/${AUTH_LIBRARY_VERSION}` });
  if (nodeVersion) headers.set("x-goog-api-client", `gl-node/${nodeVersion}`);
  if (accept) headers.set("Accept", "application/json");
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, { method: "POST", headers, body: new URLSearchParams(form) });
    } catch (error) {
      if (attempt >= RETRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, ((2 ** (attempt + 1) - 1) / 2) * 1000));
      continue;
    }
    if (!response.ok && retryable(response.status) && attempt < RETRIES) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, ((2 ** (attempt + 1) - 1) / 2) * 1000));
      continue;
    }
    const text = await response.text();
    let data: TokenReply = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
    return { status: response.status, data };
  }
};

const httpErrorMessage = (status: number, data: TokenReply) => {
  if (typeof data.error === "string" && data.error) return data.error;
  const nested = (data.error as { message?: unknown } | undefined)?.message;
  return typeof nested === "string" ? nested : `Request failed with status code ${status}`;
};

const toToken = (data: TokenReply): Token => ({
  accessToken: data.access_token as string,
  expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : null,
});

const serviceAccountSource = (file: CredentialFile, scopes: string[]): TokenSource => {
  if (!file.client_email) throw new Error("The incoming JSON object does not contain a client_email field");
  if (!file.private_key) throw new Error("The incoming JSON object does not contain a private_key field");
  let key: Promise<CryptoKey> | undefined;
  return {
    fetchToken: async () => {
      key ??= crypto.subtle.importKey(
        "pkcs8",
        pemToDer(file.private_key as string),
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const iat = Math.floor(Date.now() / 1000);
      const header = base64url(JSON.stringify({ alg: "RS256" }));
      const claims = base64url(
        JSON.stringify({ iss: file.client_email, scope: scopes.join(" "), aud: TOKEN_URL, exp: iat + 3600, iat }),
      );
      const signature = new Uint8Array(
        await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await key, new TextEncoder().encode(`${header}.${claims}`)),
      );
      const { status, data } = await tokenRequest(
        TOKEN_URL,
        { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${base64url(signature)}` },
        true,
      );
      if (status >= 200 && status < 300) return toToken(data);
      throw new Error(typeof data.error === "string" && data.error ? `${data.error}: ${data.error_description}` : httpErrorMessage(status, data));
    },
  };
};

const userSource = (file: CredentialFile): TokenSource => {
  if (!file.client_id) throw new Error("The incoming JSON object does not contain a client_id field");
  if (!file.client_secret) throw new Error("The incoming JSON object does not contain a client_secret field");
  if (!file.refresh_token) throw new Error("The incoming JSON object does not contain a refresh_token field");
  return {
    quotaProject: file.quota_project_id,
    fetchToken: async () => {
      const { status, data } = await tokenRequest(
        TOKEN_URL,
        {
          refresh_token: file.refresh_token as string,
          client_id: file.client_id as string,
          client_secret: file.client_secret as string,
          grant_type: "refresh_token",
        },
        false,
      );
      if (status >= 200 && status < 300) return toToken(data);
      if (status === 400 && /ReAuth/i.test(data.error_description ?? "")) throw new Error(JSON.stringify(data));
      throw new Error(httpErrorMessage(status, data));
    },
  };
};

const fromJSON = (file: CredentialFile, scopes: string[]): TokenSource => {
  if (file.type === "service_account" || (!file.type && file.private_key)) return serviceAccountSource(file, scopes);
  if (file.type === "authorized_user") return userSource(file);
  throw new Error(`Credentials of type "${file.type}" are not supported for Vertex AI here; use a service account key or gcloud user credentials.`);
};

const readCredentialFile = async (path: string): Promise<CredentialFile> => {
  const { readFile } = await import("node:fs/promises");
  return JSON.parse(await readFile(path, "utf8")) as CredentialFile;
};

const wellKnownFile = async (): Promise<string | undefined> => {
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const { access } = await import("node:fs/promises");
  const isWindows = processLike()?.platform === "win32";
  const dir = isWindows ? readEnv("APPDATA") : join(readEnv("HOME") ?? homedir(), ".config");
  if (!dir) return undefined;
  const file = join(dir, "gcloud", "application_default_credentials.json");
  try {
    await access(file);
    return file;
  } catch {
    return undefined;
  }
};

const metadataSource = async (): Promise<TokenSource | undefined> => {
  const host = readEnv("GCE_METADATA_HOST") ? `http://${readEnv("GCE_METADATA_HOST")}` : METADATA_HOST;
  try {
    const probe = await fetch(`${host}/computeMetadata/v1/instance`, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(3000),
    });
    if (probe.headers.get("metadata-flavor") !== "Google") return undefined;
  } catch {
    return undefined;
  }
  return {
    fetchToken: async () => {
      const response = await fetch(`${host}${METADATA_TOKEN_PATH}`, { headers: { "Metadata-Flavor": "Google" } });
      if (!response.ok) throw new Error(`Could not refresh access token: metadata server returned ${response.status}`);
      const data = (await response.json()) as { access_token: string; expires_in?: number };
      return {
        accessToken: data.access_token,
        expiresAt: typeof data.expires_in === "number" ? Date.now() + data.expires_in * 1000 : null,
      };
    },
  };
};

export class GoogleAuth {
  private source?: Promise<TokenSource>;
  private token?: Token;
  private pending?: Promise<Token>;
  private readonly scopes: string[];

  constructor(private readonly options: GoogleAuthOptions = {}) {
    this.scopes = typeof options.scopes === "string" ? [options.scopes] : (options.scopes ?? []);
  }

  private resolveSource(): Promise<TokenSource> {
    this.source ??= (async () => {
      if (this.options.credentials) return fromJSON(this.options.credentials, this.scopes);
      const path = this.options.keyFilename ?? readEnv("GOOGLE_APPLICATION_CREDENTIALS") ?? (await wellKnownFile());
      if (path) return fromJSON(await readCredentialFile(path), this.scopes);
      const metadata = await metadataSource();
      if (metadata) return metadata;
      throw new Error(
        "Could not load the default credentials. Browse to https://cloud.google.com/docs/authentication/getting-started for more information.",
      );
    })();
    this.source.catch(() => {
      this.source = undefined;
    });
    return this.source;
  }

  private async accessToken(source: TokenSource): Promise<string> {
    const token = this.token;
    if (token && (token.expiresAt === null || token.expiresAt - Date.now() > EAGER_REFRESH_MS)) return token.accessToken;
    this.pending ??= source.fetchToken().finally(() => {
      this.pending = undefined;
    });
    this.token = await this.pending;
    return this.token.accessToken;
  }

  async getRequestHeaders(_url?: string): Promise<Headers> {
    const source = await this.resolveSource();
    const headers = new Headers({ authorization: `Bearer ${await this.accessToken(source)}` });
    if (source.quotaProject) headers.set("x-goog-user-project", source.quotaProject);
    return headers;
  }
}
