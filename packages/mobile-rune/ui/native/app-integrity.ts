/// <reference path="../../js/natives.d.ts" />
// App Attest for the email sign-in link, as the React Native app 1.0.49 did it
// (packages/mobile/src/lib/app-integrity.ts with @expo/app-integrity): the backend
// (workers/cloud-builder/src/auth/integrity.ts) takes a proof that this is the real app on a real
// iPhone in `x-stella-app-integrity` in place of the human check. Swift talks to Apple
// (ios/StellaRune/AppAttest.swift); this file asks the backend for a one-time challenge, keeps the
// key's id in the Keychain (per server, under the React Native app's names, which
// LegacyMigration.swift brings over), attests the key the first time and signs with it after.
//
// Only where Apple supports it and the app is the store's (`com.stella.mobile`, the one bundle
// the backend accepts); anywhere else, and whenever a proof can't be made, sign-in keeps the human
// check (js/ui-replace/platform/auth/challenge-token.ts).

import {
  APP_INTEGRITY_CHALLENGE_PATH,
  APP_INTEGRITY_HEADER,
  appIntegrityChallengeString,
  encodeAppIntegrityProof,
  type AppIntegrityProof,
  type AppIntegrityPurpose,
} from "../../../contracts/app-integrity";
import { fetchWithDeadline, REQUEST_BUDGET_MS } from "../../../contracts/request-deadline";
import { requireBackendUrl } from "@/platform/backend/backend-url";
import { secureKeyFor } from "../../js/servers";
import { phoneRequest, PhoneRequestError } from "./app";

const KEY_ID_ITEM = "stella-app-attest.key-id";
const ATTESTED_ITEM = "stella-app-attest.attested";
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;

const log = (msg: string) => console.info(`[attest] ${msg}`);

const read = (item: string): string | null => __native.secureGet?.(secureKeyFor(item))?.trim() || null;
const write = (item: string, value: string) => {
  if (!__native.secureSet?.(secureKeyFor(item), value)) throw new Error("This phone couldn't keep its App Attest key.");
};
const remove = (item: string) => __native.secureRemove?.(secureKeyFor(item));

let supported: Promise<boolean> | null = null;

/** Apple's App Attest on this device, in the store's app. */
export const appAttestSupported = (): Promise<boolean> =>
  (supported ??= phoneRequest<{ supported?: boolean }>("attest.supported")
    .then((r) => r.supported === true)
    .catch(() => false));

/** Drops the key, so the next proof makes and attests a new one. */
export const forgetAppAttestKey = () => {
  remove(KEY_ID_ITEM);
  remove(ATTESTED_ITEM);
};

async function requestChallenge(purpose: AppIntegrityPurpose): Promise<string> {
  const response = await fetchWithDeadline(
    fetch,
    `${requireBackendUrl()}${APP_INTEGRITY_CHALLENGE_PATH}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ purpose }) },
    { label: "app verification", timeoutMs: REQUEST_BUDGET_MS.call },
  );
  const body = (await response.json().catch(() => null)) as { nonce?: unknown; expiresAt?: unknown; message?: unknown; error?: unknown } | null;
  if (!response.ok) throw new Error(`challenge: ${response.status} ${String(body?.message ?? body?.error ?? "")}`.trim());
  if (typeof body?.nonce !== "string" || !NONCE.test(body.nonce) || typeof body.expiresAt !== "number" || !(body.expiresAt > 0)) {
    throw new Error("challenge: invalid");
  }
  return body.nonce;
}

async function keyId(): Promise<string> {
  const stored = read(KEY_ID_ITEM);
  if (stored) return stored;
  const made = (await phoneRequest<{ keyId?: string }>("attest.generateKey")).keyId?.trim();
  if (!made) throw new Error("App Attest made no key.");
  write(KEY_ID_ITEM, made);
  remove(ATTESTED_ITEM);
  log("made a new key");
  return made;
}

async function proofFor(purpose: AppIntegrityPurpose, nonce: string, renewed = false): Promise<AppIntegrityProof> {
  const id = await keyId();
  const challenge = appIntegrityChallengeString(purpose, nonce);
  try {
    if (read(ATTESTED_ITEM) === id) {
      const { assertion } = await phoneRequest<{ assertion: string }>("attest.assertion", { keyId: id, challenge });
      return { platform: "ios", purpose, nonce, keyId: id, assertion };
    }
    const { attestation } = await phoneRequest<{ attestation: string }>("attest.attestKey", { keyId: id, challenge });
    write(ATTESTED_ITEM, id);
    log("attested the key");
    return { platform: "ios", purpose, nonce, keyId: id, attestation };
  } catch (error) {
    // Apple no longer knows the key (or it can't be attested again): a new one, once.
    if (!renewed && error instanceof PhoneRequestError && error.code === "invalid-key") {
      log("Apple refused the key; making a new one");
      forgetAppAttestKey();
      return await proofFor(purpose, nonce, true);
    }
    throw error;
  }
}

/** The proof's header, or null where App Attest isn't for this app or no proof could be made. */
export async function appIntegrityHeaders(purpose: AppIntegrityPurpose): Promise<Record<string, string> | null> {
  if (!(await appAttestSupported())) return null;
  try {
    const nonce = await requestChallenge(purpose);
    return { [APP_INTEGRITY_HEADER]: encodeAppIntegrityProof(await proofFor(purpose, nonce)) };
  } catch (error) {
    log(`no proof: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The backend's integrity error code on a refused request (`integrity_key_unknown`, `integrity_invalid`), else null. */
export async function integrityErrorOf(response: Response): Promise<string | null> {
  if (response.ok || (response.status !== 400 && response.status !== 403)) return null;
  const body: unknown = await response.clone().json().catch(() => null);
  if (!isRecord(body)) return null;
  for (const value of [body.code, body.error, isRecord(body.error) ? body.error.code : undefined]) {
    if (typeof value === "string" && value.toLowerCase().startsWith("integrity_")) return value.toLowerCase();
  }
  return null;
}
