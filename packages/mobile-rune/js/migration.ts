/// <reference path="./natives.d.ts" />
// What the Android app found when it replaced the React Native app in place
// (android/…/LegacyMigration.kt writes it before the JS starts). An account whose saved session
// couldn't be read signs in again, and the sign-in screen says why, until it has.

import { getAuthSessionSnapshot, subscribeAuthSession } from "@/global/auth/services/auth-session";

const KEY = "stella-mobile.migration.v1";

type Result = { signInAgain?: boolean };

const read = (): Result | null => {
  try {
    const raw = __native.storageGet(KEY);
    return raw ? (JSON.parse(raw) as Result) : null;
  } catch {
    return null;
  }
};

export const signInAgainAfterUpdate = (): boolean => read()?.signInAgain === true;

/** Clears the sign-in-again note the first time an account is signed in, by any route (the sign-in screen, a link, a dev token). */
export const watchSignInAfterUpdate = () => {
  if (!signInAgainAfterUpdate()) return;
  let stop: (() => void) | null = null;
  const check = () => {
    if (getAuthSessionSnapshot().status !== "authenticated") return;
    const result = read();
    if (result?.signInAgain) __native.storageSet(KEY, JSON.stringify({ ...result, signInAgain: false }));
    stop?.();
    stop = null;
  };
  stop = subscribeAuthSession(check);
  check();
};
