type ProcessLike = { env?: Record<string, string | undefined>; version?: string; platform?: string; arch?: string };

export const processLike = (): ProcessLike | undefined => {
  const candidate = (globalThis as { process?: unknown }).process;
  return Object.prototype.toString.call(candidate ?? 0) === "[object process]" ? (candidate as ProcessLike) : undefined;
};

/** Reads an environment variable the way the vendor SDKs do: trimmed, unset when blank. */
export const readEnv = (name: string): string | undefined => {
  const value = (globalThis as { process?: ProcessLike }).process?.env?.[name];
  return value?.trim() || undefined;
};
