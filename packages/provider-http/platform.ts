import { processLike } from "./env.ts";

const normalizeArch = (arch: string): string => {
  if (arch === "x32") return "x32";
  if (arch === "x86_64" || arch === "x64") return "x64";
  if (arch === "arm") return "arm";
  if (arch === "aarch64" || arch === "arm64") return "arm64";
  return arch ? `other:${arch}` : "unknown";
};

const normalizePlatform = (raw: string): string => {
  const platform = raw.toLowerCase();
  if (platform.includes("ios")) return "iOS";
  if (platform === "android") return "Android";
  if (platform === "darwin") return "MacOS";
  if (platform === "win32") return "Windows";
  if (platform === "freebsd") return "FreeBSD";
  if (platform === "openbsd") return "OpenBSD";
  if (platform === "linux") return "Linux";
  return platform ? `Other:${platform}` : "Unknown";
};

/** The X-Stainless-* identification headers the OpenAI and Anthropic SDKs send, for `version`. */
export const stainlessPlatformHeaders = (version: string): Record<string, string> => {
  const proc = processLike();
  if (proc) {
    return {
      "X-Stainless-Lang": "js",
      "X-Stainless-Package-Version": version,
      "X-Stainless-OS": normalizePlatform(proc.platform ?? "unknown"),
      "X-Stainless-Arch": normalizeArch(proc.arch ?? "unknown"),
      "X-Stainless-Runtime": "node",
      "X-Stainless-Runtime-Version": proc.version ?? "unknown",
    };
  }
  return {
    "X-Stainless-Lang": "js",
    "X-Stainless-Package-Version": version,
    "X-Stainless-OS": "Unknown",
    "X-Stainless-Arch": "unknown",
    "X-Stainless-Runtime": "unknown",
    "X-Stainless-Runtime-Version": "unknown",
  };
};
