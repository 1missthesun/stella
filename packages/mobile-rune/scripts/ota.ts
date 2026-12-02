// JS-only over-the-air updates for Stella Rune (iOS ios/StellaRune/Ota.swift, Android Ota.kt).
//
//   bun scripts/ota.ts abi ios|android
//       The native ABI: a fingerprint of everything native the JS bundle runs on (the engine and
//       the Rune fork pin, the platform shell, its build script, the bundled fonts). Any change to
//       those gives a new ABI, and a phone only takes an OTA built for its own.
//   bun scripts/ota.ts base ios|android --js <built js dir> --backend <dev|prod|url>
//       Prints ota-base.json, which the build scripts put beside the baked app.js: the binary's
//       ABI, the baked bundle's jsVersion and the channel it reads OTAs from.
//   bun scripts/ota.ts publish ios|android --channel production|development --key <private.pem>
//       [--native-ref <commit of the store/TestFlight binary>] [--js <built js dir>] [--rollback]
//       [--out <dir>] [--dry-run] [--key-id <id>]
//       Builds a fresh bundle (or takes --js), signs a manifest for this tree's ABI and uploads it to
//       dl.stella.sh (R2 bucket stella-files): files first, under mobile-ota/files/<sha256>
//       (immutable), then the pointer mobile-ota/<channel>/<platform>/<abi>.json. --native-ref
//       refuses when any native input differs from that commit's (the OTA would match no binary).
//       A bundle's bundle.json (js/build.ts) must record this tree's ABI, the channel's backend
//       and the digest of its files as they are now, or a production publish stops before signing.
//       --rollback publishes a signed "run the baked bundle" manifest instead. --out writes the
//       files there and uploads nothing (a local test server).
//   bun scripts/ota.ts keygen --out <dir>
//       A new P-256 signing key pair: private.pem (keep it secret) and public.der.b64 (what the
//       apps trust, in Ota.swift / Ota.kt).
//
// The pointer is {manifest, signature, keyId}: `manifest` is the JSON text that was signed
// (ECDSA P-256 over SHA-256, DER, base64), so the phone verifies the exact bytes before reading
// any field. See the README's "Over-the-air JS updates".

import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bundleDigest, bundleFiles, type BundleInfo, nativeAbi as abiOf, nativeInputs, PLATFORMS, type Platform, REPO } from "./native-abi";

const MOBILE = path.resolve(import.meta.dir, "..");
const BUCKET = process.env.R2_BUCKET || "stella-files";
const RELEASES = (process.env.STELLA_RELEASES_URL || "https://dl.stella.sh").replace(/\/+$/, "");
const IMMUTABLE = "public, max-age=31536000, immutable";
/** Short: a newer OTA (or a rollback) reaches phones within about a minute of the CDN's copy expiring. */
const POINTER_CACHE = "public, max-age=60";

/** The keys the apps trust (keep in step with Ota.swift and Ota.kt). Development is trusted by dev builds only. */
const TRUSTED: Record<string, string> = {
  "prod-2026-12": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE2+EfOoC/rqmFpyuBMhobkgDACr1tGIpdjD5/blWuJE/dLqrm8i1bsZOTW2q000wrMFYIpwcovL/fXGhUh+Yzog==",
  "dev-2026-12": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMEP76tb7DIUvly/H4sTwT28TN4Rfc423jbt3ZOYt64R7QJCkNO8UvtAtrTx2eeJMYeWIFPuJUKDENTXArzETKA==",
};
const CHANNEL_KEY: Record<string, string> = { production: "prod-2026-12", development: "dev-2026-12" };

const [mode, ...args] = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name: string) => args.includes(`--${name}`);
const fail = (message: string): never => {
  console.error(`[ota] ${message}`);
  process.exit(1);
};
const log = (message: string) => console.error(`[ota] ${message}`);
const run = (cmd: string, cmdArgs: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) => {
  const r = spawnSync(cmd, cmdArgs, { encoding: "utf8", maxBuffer: 1 << 28, cwd: opts.cwd ?? REPO, env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0) fail(`${cmd} ${cmdArgs.slice(0, 3).join(" ")} exited ${r.status ?? r.error?.message}: ${(r.stderr || "").slice(-800)}`);
  return (r.stdout ?? "").trim();
};
const platformArg = (): Platform => {
  const p = args.find((a) => !a.startsWith("--") && PLATFORMS.includes(a as Platform)) as Platform | undefined;
  return p ?? fail("name the platform: ios or android");
};

// ── The native ABI ─────────────────────────────────────────────────────────────────────────────

/** This checkout's native ABI (scripts/native-abi.ts). */
export const nativeAbi = (platform: Platform) => {
  try {
    return abiOf(platform);
  } catch (e) {
    return fail((e as Error).message);
  }
};

// ── The baked bundle's description ───────────────────────────────────────────────────────────────

const channelOf = (backend: string) => (backend === "prod" ? "production" : backend === "dev" ? "development" : "none");

const readBundleInfo = (jsDir: string) => {
  const file = path.join(jsDir, "bundle.json");
  if (!fs.existsSync(file)) fail(`${jsDir} has no bundle.json: build it with js/build.ts`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as BundleInfo;
};

// ── Publishing ───────────────────────────────────────────────────────────────────────────────────

const r2Put = (key: string, file: string, contentType: string, cacheControl: string) => {
  if (process.env.R2_ENDPOINT && process.env.R2_BUCKET) {
    run("aws", ["s3", "cp", file, `s3://${BUCKET}/${key}`, "--endpoint-url", process.env.R2_ENDPOINT, "--content-type", contentType, "--cache-control", cacheControl, "--only-show-errors"]);
  } else {
    run("bunx", ["wrangler", "r2", "object", "put", `${BUCKET}/${key}`, "--file", file, "--remote", "--content-type", contentType, "--cache-control", cacheControl]);
  }
  log(`uploaded ${key}`);
};

/** What the phone does with a pointer, step for step: the key for the channel, the signature over the exact text, then the fields. */
const checkPointer = (text: string, platform: Platform, channel: string, abi: string) => {
  const p = JSON.parse(text) as { manifest: string; signature: string; keyId: string };
  if (p.keyId !== CHANNEL_KEY[channel]) fail(`pointer signed with ${p.keyId}, not ${CHANNEL_KEY[channel]}`);
  const key = createPublicKey({ key: Buffer.from(TRUSTED[p.keyId]!, "base64"), format: "der", type: "spki" });
  if (!verify("sha256", Buffer.from(p.manifest, "utf8"), { key, dsaEncoding: "der" }, Buffer.from(p.signature, "base64"))) fail("the pointer's signature doesn't verify");
  const m = JSON.parse(p.manifest);
  if (m.platform !== platform || m.channel !== channel || m.abi !== abi) fail("the pointer's manifest is for another platform, channel or ABI");
  return m;
};

const publish = async () => {
  const platform = platformArg();
  const channel = option("channel") ?? fail("pass --channel production|development");
  if (!CHANNEL_KEY[channel]) fail(`unknown channel ${channel}`);
  const keyFile = option("key") ?? process.env.STELLA_MOBILE_OTA_KEY_FILE ?? fail("pass --key <private.pem> (or STELLA_MOBILE_OTA_KEY_FILE)");
  const keyId = option("key-id") ?? CHANNEL_KEY[channel]!;
  const privateKey = createPrivateKey(fs.readFileSync(keyFile));
  // The key must be the one the channel's phones trust.
  const derived = createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64");
  if (derived !== TRUSTED[keyId]) fail(`${keyFile} isn't the ${keyId} key the apps trust`);

  const abi = nativeAbi(platform);
  const nativeRef = option("native-ref");
  if (nativeRef) {
    const changed = run("git", ["diff", "--name-only", nativeRef, "--", ...nativeInputs(platform)]).split("\n").filter(Boolean);
    const untracked = run("git", ["ls-files", "--others", "--exclude-standard", "--", ...nativeInputs(platform)]).split("\n").filter(Boolean);
    if (changed.length || untracked.length) {
      fail(`the native side differs from ${nativeRef} (the binary), so no phone would take this OTA:\n  ${[...changed, ...untracked].slice(0, 30).join("\n  ")}\nPublish from a tree whose native inputs match the binary's (cherry-pick the JS changes onto its commit).`);
    }
  } else if (channel === "production") {
    log("no --native-ref: trusting that a production binary has this tree's native side");
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "stella-ota-"));
  try {
    const createdAt = new Date().toISOString();
    let manifest: Record<string, unknown>;
    let jsDir = "";
    if (has("rollback")) {
      manifest = { format: 1, platform, channel, abi, jsVersion: Math.floor(Date.now() / 1000), bundleId: null, files: [], commit: run("git", ["rev-parse", "HEAD"]), createdAt };
    } else {
      jsDir = option("js") ?? "";
      if (!jsDir) {
        jsDir = path.join(work, "js");
        // Only the channel's backend and the checked-in renderer env reach the bundle (as a store build's).
        const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITE|NEXT_PUBLIC|STELLA_JS)_/.test(k)));
        const backend = channel === "production" ? "prod" : "dev";
        const r = spawnSync("bun", [path.join(MOBILE, "js/build.ts"), "--out", jsDir, "--backend", backend], { cwd: REPO, env, stdio: "inherit" });
        if (r.status !== 0) fail("the JS bundle failed to build");
      }
      // Production always (a --js dir too); development when built here (a --js test bundle may be anything).
      if (channel === "production" || !option("js")) {
        const text = fs.readFileSync(path.join(jsDir, "app.js"), "utf8");
        const want = channel === "production" ? "stella-v2-cloud-builder-prod" : "stella-v2-cloud-builder-dev";
        const other = channel === "production" ? "stella-v2-cloud-builder-dev" : "stella-v2-cloud-builder-prod";
        if (!text.includes(want) || text.includes(other)) fail(`the bundle doesn't talk to the ${channel} backend only`);
      }
      const info = readBundleInfo(jsDir);
      const files = bundleFiles(jsDir);
      const bundleId = bundleDigest(files);
      // The bundle's own record of what it was built against (js/build.ts), checked before anything
      // is signed: a bundle built in another checkout (another native bridge, another backend) or
      // changed since its build must not be certified for this tree's ABI. Production always; a
      // development --js test bundle may be hand-made, so there a gap is only reported.
      const problems: string[] = [];
      if (info.bundleId !== bundleId) problems.push(info.bundleId ? `its files changed after it was built (digest ${bundleId.slice(0, 12)}, built as ${info.bundleId.slice(0, 12)})` : "its bundle.json records no digest of its files");
      if (info.abi?.[platform] !== abi) problems.push(info.abi?.[platform] ? `it was built against native ABI ${info.abi[platform]}, not this tree's ${abi}` : `its bundle.json records no ${platform} native ABI`);
      const wantBackend = channel === "production" ? "prod" : "dev";
      if (info.backend !== wantBackend) problems.push(`it was built for backend ${info.backend ?? "(none)"}, not ${wantBackend}`);
      if (problems.length) {
        const text = `the bundle in ${jsDir} doesn't match what this ${channel} OTA would certify:\n  ${problems.join("\n  ")}\nBuild it in this checkout (leave out --js), at the binary's native side.`;
        if (channel === "production" || !option("js")) fail(text);
        log(`warning: ${text}`);
      }
      manifest = { format: 1, platform, channel, abi, jsVersion: info.jsVersion, bundleId, files, commit: info.commit, createdAt };
    }
    const text = JSON.stringify(manifest);
    const signature = sign("sha256", Buffer.from(text, "utf8"), { key: privateKey, dsaEncoding: "der" }).toString("base64");
    const pointer = JSON.stringify({ manifest: text, signature, keyId });
    checkPointer(pointer, platform, channel, abi);
    const pointerKey = `mobile-ota/${channel}/${platform}/${abi}.json`;
    const pointerFile = path.join(work, "pointer.json");
    fs.writeFileSync(pointerFile, pointer);

    const files = manifest.files as { path: string; sha256: string; size: number }[];
    const out = option("out");
    if (out) {
      fs.mkdirSync(path.join(out, "mobile-ota/files"), { recursive: true });
      for (const f of files) fs.copyFileSync(path.join(jsDir, f.path), path.join(out, "mobile-ota/files", f.sha256));
      fs.mkdirSync(path.dirname(path.join(out, pointerKey)), { recursive: true });
      fs.copyFileSync(pointerFile, path.join(out, pointerKey));
      log(`wrote ${files.length} file(s) and ${pointerKey} under ${out}`);
    } else if (has("dry-run")) {
      log(`dry run: would upload ${files.length} file(s) and ${pointerKey}`);
    } else {
      // Files before the pointer, so a phone never reads a pointer naming a missing file.
      for (const f of files) {
        const head = await fetch(`${RELEASES}/mobile-ota/files/${f.sha256}`, { method: "HEAD" }).catch(() => null);
        if (head?.ok && Number(head.headers.get("content-length")) === f.size) continue;
        const type = f.path.endsWith(".js") ? "text/javascript" : "application/octet-stream";
        r2Put(`mobile-ota/files/${f.sha256}`, path.join(jsDir, f.path), type, IMMUTABLE);
      }
      r2Put(pointerKey, pointerFile, "application/json", POINTER_CACHE);
      // What a phone will read: the CDN's copy may lag by its cache time.
      const served = await fetch(`${RELEASES}/${pointerKey}?at=${Date.now()}`).then((r) => (r.ok ? r.text() : "")).catch(() => "");
      if (served) checkPointer(served, platform, channel, abi);
      log(served === pointer ? "the CDN serves the new pointer" : "uploaded; the CDN may serve the previous pointer for up to a minute");
    }
    console.log(JSON.stringify({ pointer: `${RELEASES}/${pointerKey}`, abi, channel, platform, jsVersion: manifest.jsVersion, bundleId: manifest.bundleId, files: files.length }, null, 2));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
};

// ── Commands ─────────────────────────────────────────────────────────────────────────────────────

if (mode === "abi") {
  console.log(nativeAbi(platformArg()));
} else if (mode === "base") {
  const platform = platformArg();
  const jsDir = option("js") ?? fail("pass --js <built js dir>");
  const backend = option("backend") ?? fail("pass --backend dev|prod|<url>");
  const info = readBundleInfo(jsDir);
  const abi = nativeAbi(platform);
  if (info.abi?.[platform] && info.abi[platform] !== abi) fail(`the baked bundle was built against native ABI ${info.abi[platform]}, not this tree's ${abi}`);
  console.log(JSON.stringify({ abi, jsVersion: info.jsVersion, commit: info.commit, channel: channelOf(backend) }));
} else if (mode === "publish") {
  await publish();
} else if (mode === "keygen") {
  const out = option("out") ?? fail("pass --out <dir>");
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  fs.writeFileSync(path.join(out, "private.pem"), privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  fs.writeFileSync(path.join(out, "public.der.b64"), publicKey.export({ format: "der", type: "spki" }).toString("base64") + "\n");
  log(`wrote ${out}/private.pem (secret) and ${out}/public.der.b64`);
} else {
  fail("usage: ota.ts abi|base|publish|keygen … (see the top of the file)");
}
