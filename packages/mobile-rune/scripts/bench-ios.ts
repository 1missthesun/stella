// Repeatable performance benchmark of the dev build on an iOS Simulator, through the debug
// driver (Documents/driver.txt) and the trace the app records (perf-<label>.json with the
// engine's per-tick phases, jstrace-<label>.json, marks.json). The app must be installed and
// signed in, with a long chat (scroll) and Drive files (viewer).
//   bun scripts/bench-ios.ts --udid <udid> --out <dir> [--runs 3] [--only drawer,scroll,typing,tabs,files,resume,idle,stream] [--cold-shaders]
// Writes <out>/runs.json (every recording) and <out>/summary.json (medians per metric).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const arg = (name: string, d?: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1]! : d;
};
const udid = arg("--udid")!;
const out = path.resolve(arg("--out", "bench-out")!);
const runs = Number(arg("--runs", "3"));
const only = arg("--only")?.split(",");
const coldShaders = process.argv.includes("--cold-shaders");
const bundle = arg("--bundle", "com.stella.rune.dev")!;
if (!udid) throw new Error("--udid required");
fs.mkdirSync(out, { recursive: true });

const sh = (cmd: string, args: string[]) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return (r.stdout ?? "").trim();
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docs = () => path.join(sh("xcrun", ["simctl", "get_app_container", udid, bundle, "data"]), "Documents");
const drv = (...lines: string[]) => fs.appendFileSync(path.join(docs(), "driver.txt"), lines.join("\n") + "\n");

// The screen in points (simctl reports pixels; these sims are 3x).
const [W, H] = (() => {
  const tmp = path.join(out, ".probe.png");
  sh("xcrun", ["simctl", "io", udid, "screenshot", "--type=png", tmp]);
  const b = fs.readFileSync(tmp);
  fs.rmSync(tmp);
  return [b.readUInt32BE(16) / 3, b.readUInt32BE(20) / 3];
})();
const P = {
  account: [31, 81],
  gear: [W - 31, 81],
  tab: (i: number) => [W * (0.182 + 0.212 * i), H - 53] as const,
  composer: [W / 2 - 20, H - 117],
  send: [W - 34, H - 112],
  chatMid: [W / 2, H * 0.45],
  below: [W / 2, H * 0.93],
};
const tap = (p: readonly number[]) => `tap?x=${p[0]!.toFixed(0)}&y=${p[1]!.toFixed(0)}`;

type Rec = Record<string, unknown>;
const results: Rec[] = [];

const readJson = (f: string) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};

async function waitFile(f: string, ms = 6000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (fs.existsSync(f)) {
      await sleep(150);
      return readJson(f);
    }
    await sleep(100);
  }
  return null;
}

const q = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p + 0.5))]!;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const r1 = (x: number) => Math.round(x * 10) / 10;

/** One recording's metrics, from the app's perf + engine trace + JS trace. */
function analyze(label: string, perf: any, js: any): Rec {
  const eng = perf?.engine;
  const cols: string[] = eng?.columns ?? [];
  const c = (k: string) => cols.indexOf(k);
  const ticks: number[][] = eng?.frames ?? [];
  const drawn = ticks.filter((t) => t[c("drew")] === 1);
  const at = ticks.map((t) => t[c("at")]!);
  // Only a gap the earlier tick asked to close at once can miss a vsync: after a rest the
  // display link sleeps until a wake, and that wait is idle time.
  const gaps = at.slice(1).map((v, i) => v - at[i]!).filter((_, i) => c("cont") < 0 || ticks[i + 1]![c("cont")] === 1);
  const nominal = q(gaps.filter((g) => g < 40), 0.5) || 16.67;
  const budget = nominal;
  const missed = gaps.reduce((n, g) => n + (g > nominal * 1.5 ? Math.round(g / nominal) - 1 : 0), 0);
  const ms = (k: string) => drawn.map((t) => t[c(k)]! / 1000);
  const total = ms("total");
  const phase = (k: string) => ({ mean: r1(mean(ms(k)) * 100) / 100, p95: r1(q(ms(k), 0.95) * 100) / 100, max: r1(Math.max(0, ...ms(k)) * 100) / 100 });
  const commits: any[] = eng?.commits ?? [];
  const inputs = commits.filter((x) => typeof x.input_to_frame_ms === "number");
  const tasks: [string, number, number][] = js?.tasks ?? [];
  return {
    label,
    ticks: ticks.length,
    drawn: drawn.length,
    drawnPerSec: at.length > 1 ? r1(drawn.length / ((at[at.length - 1]! - at[0]!) / 1000)) : null,
    vsyncMs: r1(nominal),
    missedVsyncs: missed,
    worstGapMs: r1(Math.max(0, ...gaps)),
    frameMs: { p50: r1(q(total, 0.5) * 100) / 100, p95: r1(q(total, 0.95) * 100) / 100, p99: r1(q(total, 0.99) * 100) / 100, max: r1(Math.max(0, ...total) * 100) / 100 },
    overBudget: total.filter((t) => t > budget).length,
    phases: Object.fromEntries(["stage", "acquire", "update", "poll", "drain", "view", "prepare", "encode", "submit", "sync"].map((k) => [k, phase(k)])),
    ops: drawn.reduce((n, t) => n + t[c("ops")]!, 0),
    commits: commits.length,
    commitToFrameMs: { p50: r1(q(commits.map((x) => x.t0_to_frame_ms), 0.5)), p95: r1(q(commits.map((x) => x.t0_to_frame_ms), 0.95)) },
    inputToFrameMs: inputs.length ? { n: inputs.length, p50: r1(q(inputs.map((x) => x.input_to_frame_ms), 0.5)), p95: r1(q(inputs.map((x) => x.input_to_frame_ms), 0.95)), max: r1(Math.max(...inputs.map((x) => x.input_to_frame_ms))), events: [...new Set(inputs.map((x) => x.event))] } : null,
    jsBusyMs: js ? r1(Object.values(js.busy as Record<string, number>).reduce((a, b) => a + b, 0)) : null,
    jsLongTasks: tasks.filter((t) => t[2] > 16.7).length,
    jsWorstTaskMs: r1(Math.max(0, ...tasks.map((t) => t[2]))),
    bridge: js?.bridge ?? null,
    rssMB: r1(perf?.rssMB ?? NaN),
  };
}

let seq = 0;
const appPid = () => sh("xcrun", ["simctl", "spawn", udid, "launchctl", "list"]).split("\n").find((l) => l.includes(bundle))?.split(/\s+/)[0];
/** The app process's CPU time so far, in seconds (`ps` time is [[h:]m:]s.cc). */
const cpuSeconds = (pid: string | undefined) => {
  if (!pid) return NaN;
  const [t] = sh("ps", ["-o", "time=", "-p", pid]).trim().split(/\s+/);
  return (t ?? "").split(":").map(Number).reduce((a, b) => a * 60 + b, 0);
};

async function record(name: string, steps: () => Promise<void>): Promise<Rec> {
  const label = `${name}-${++seq}`;
  const d = docs();
  for (const f of [`perf-${label}.json`, `jstrace-${label}.json`]) fs.rmSync(path.join(d, f), { force: true });
  drv(`perf?start=${label}`);
  await sleep(250);
  const pid = appPid();
  const cpu0 = cpuSeconds(pid);
  const t0 = Date.now();
  await steps();
  const cpuPct = r1(((cpuSeconds(pid) - cpu0) / ((Date.now() - t0) / 1000)) * 100);
  drv(`perf?stop=${label}`);
  const perf = await waitFile(path.join(d, `perf-${label}.json`));
  const js = await waitFile(path.join(d, `jstrace-${label}.json`), 2000);
  fs.mkdirSync(path.join(out, "raw"), { recursive: true });
  if (perf) fs.writeFileSync(path.join(out, "raw", `perf-${label}.json`), JSON.stringify(perf));
  if (js) fs.writeFileSync(path.join(out, "raw", `jstrace-${label}.json`), JSON.stringify(js));
  const a = { scenario: name, cpuPct, ...analyze(label, perf, js) };
  results.push(a);
  console.log(`${label}: frame p50 ${(a as any).frameMs.p50} p95 ${(a as any).frameMs.p95} max ${(a as any).frameMs.max} ms, missed ${(a as any).missedVsyncs}, worst gap ${(a as any).worstGapMs} ms, cpu ${cpuPct}%`);
  return a;
}

async function coldLaunch(): Promise<Rec> {
  sh("xcrun", ["simctl", "terminate", udid, bundle]);
  await sleep(800);
  const d = docs();
  // iOS drops an app's compiled-shader cache when the app is updated; this replays that launch.
  if (coldShaders) {
    for (const c of ["com.apple.metal", "com.apple.gpuarchiver", "com.apple.metalfe"]) {
      fs.rmSync(path.join(d, "..", "Library", "Caches", bundle, c), { recursive: true, force: true });
    }
  }
  fs.rmSync(path.join(d, "marks.json"), { force: true });
  fs.rmSync(path.join(d, "driver.txt"), { force: true });
  const env = { ...process.env, SIMCTL_CHILD_STELLA_PUSH: "0", SIMCTL_CHILD_STELLA_TRACE: "1" };
  spawnSync("xcrun", ["simctl", "launch", udid, bundle], { env });
  await sleep(9000);
  const marks: [string, number][] = readJson(path.join(d, "marks.json")) ?? [];
  const m = (n: string) => marks.find((x) => x[0] === n)?.[1] ?? NaN;
  const a = {
    scenario: "launch",
    firstFrameMs: r1(m("frame.first")),
    jsEvalMs: r1(m("js.eval.end") - m("js.eval.start")),
    jsEvalStartMs: r1(m("js.eval.start")),
    chatReadyMs: r1(m("chat.ready")),
    chatReadyFrameMs: r1(m("chat.ready.frame")),
    marks,
  };
  results.push(a);
  console.log(`launch: first frame ${a.firstFrameMs} ms, js eval ${a.jsEvalMs} ms, chat ready on screen ${a.chatReadyFrameMs} ms`);
  return a;
}

const want = (s: string) => !only || only.includes(s);

async function main() {
  // The first launch after an install pays for loading the new binary; it isn't counted.
  await coldLaunch();
  results.length = 0;
  for (let i = 0; i < runs; i++) {
    console.log(`— run ${i + 1}/${runs}`);
    // Launch, then the very first drawer opens of that process (cold blur/layer warmup).
    await coldLaunch();
    if (want("drawer")) {
      await record("drawer-left-first", async () => { drv(tap(P.account)); await sleep(1200); });
      await record("drawer-left-close", async () => { drv(`drag?x=${W - 20}&y=${H / 2}&dx=-320&dy=0&ms=200`); await sleep(1200); });
      await record("drawer-right-first", async () => { drv(tap(P.gear)); await sleep(1200); });
      await record("drawer-right-close", async () => { drv(`drag?x=20&y=${H / 2}&dx=320&dy=0&ms=200`); await sleep(1200); });
      await record("drawer-left-warm", async () => { drv(tap(P.account)); await sleep(1200); });
      drv(`drag?x=${W - 20}&y=${H / 2}&dx=-320&dy=0&ms=200`);
      await sleep(1200);
      await record("drawer-swipe", async () => { drv(`drag?x=6&y=${H / 2}&dx=300&dy=0&ms=260`); await sleep(1200); drv(`drag?x=${W - 20}&y=${H / 2}&dx=-320&dy=0&ms=200`); await sleep(1200); });
    }
    if (want("scroll")) {
      await record("chat-scroll", async () => {
        for (let k = 0; k < 4; k++) { drv(`drag?x=${W / 2}&y=${H * 0.3}&dx=0&dy=${H * 0.45}&ms=120`); await sleep(700); }
        for (let k = 0; k < 4; k++) { drv(`drag?x=${W / 2}&y=${H * 0.75}&dx=0&dy=${-H * 0.45}&ms=120`); await sleep(700); }
      });
    }
    if (want("typing")) {
      drv(tap(P.composer));
      await sleep(1500);
      const text = "the quick brown fox jumps";
      await record("typing", async () => {
        for (const ch of text) { drv(`type?text=${encodeURIComponent(ch)}`); await sleep(110); }
        await sleep(400);
      });
      for (let k = 0; k < text.length; k++) drv("key?name=backspace");
      await sleep(600);
      drv("blur");
      await sleep(1200);
    }
    if (want("tabs")) {
      for (const [i, n] of [[1, "schedule"], [2, "apps"], [3, "files"], [0, "chat"]] as const) {
        await record(`tab-${n}`, async () => { drv(tap(P.tab(i))); await sleep(1000); });
      }
    }
    if (want("files")) {
      drv(tap(P.tab(3)));
      await sleep(1800);
      await record("files-scroll", async () => {
        for (let k = 0; k < 2; k++) { drv(`drag?x=${W / 2}&y=${H * 0.7}&dx=0&dy=${-H * 0.3}&ms=120`); await sleep(600); drv(`drag?x=${W / 2}&y=${H * 0.3}&dx=0&dy=${H * 0.3}&ms=120`); await sleep(600); }
      });
      drv(tap(P.tab(0)));
      await sleep(1200);
    }
    if (want("resume")) {
      sh("xcrun", ["simctl", "launch", udid, "com.apple.Preferences"]);
      await sleep(2500);
      const d = docs();
      const before: [string, number][] = readJson(path.join(d, "marks.json")) ?? [];
      spawnSync("xcrun", ["simctl", "launch", udid, bundle], { env: { ...process.env, SIMCTL_CHILD_STELLA_PUSH: "0", SIMCTL_CHILD_STELLA_TRACE: "1" } });
      await sleep(2500);
      const marks: [string, number][] = (readJson(path.join(d, "marks.json")) ?? []).slice(before.length);
      const fg = marks.find((x) => x[0] === "app.foreground")?.[1];
      const fr = marks.find((x) => x[0] === "app.foreground.frame")?.[1];
      const a = { scenario: "resume", foregroundToFrameMs: fg != null && fr != null ? r1(fr - fg) : null };
      results.push(a);
      console.log(`resume: foreground → frame ${a.foregroundToFrameMs} ms`);
    }
    if (want("idle")) {
      const pid = appPid();
      await sleep(2000);
      const before = pid ? sh("ps", ["-o", "time=,rss=", "-p", pid]) : "";
      await sleep(10000);
      const after = pid ? sh("ps", ["-o", "time=,rss=", "-p", pid]) : "";
      const cpuS = (s: string) => { const [t] = s.trim().split(/\s+/); const p = (t ?? "0:0").split(":").map(Number); return p.reduce((a, b) => a * 60 + b, 0); };
      const a = { scenario: "idle", cpuPct: r1(((cpuS(after) - cpuS(before)) / 10) * 100), rssMB: r1(Number(after.trim().split(/\s+/)[1] ?? 0) / 1024) };
      results.push(a);
      console.log(`idle: cpu ${a.cpuPct}% over 10 s, rss ${a.rssMB} MB`);
    }
    // A real reply streaming in at the end of the chat (sent from the composer; costs one turn).
    if (want("stream")) {
      drv(tap(P.composer));
      await sleep(1200);
      drv(`type?text=${encodeURIComponent("Write about 250 words on how tides work, in three short paragraphs.")}`);
      await sleep(600);
      await record("stream", async () => { drv(tap(P.send)); await sleep(14000); });
      drv("blur");
      await sleep(8000);
    }
  }
  fs.writeFileSync(path.join(out, "runs.json"), JSON.stringify(results, null, 1));
  // Medians per scenario of the headline numbers.
  const by = new Map<string, Rec[]>();
  for (const r of results) by.set(r.scenario as string, [...(by.get(r.scenario as string) ?? []), r]);
  const pick = (rs: Rec[], f: (r: any) => number) => r1(q(rs.map(f).filter((x) => Number.isFinite(x)), 0.5));
  const summary: Rec = {};
  for (const [s, rs] of by) {
    if (s === "launch") summary[s] = { firstFrameMs: pick(rs, (r) => r.firstFrameMs), jsEvalMs: pick(rs, (r) => r.jsEvalMs), chatReadyFrameMs: pick(rs, (r) => r.chatReadyFrameMs) };
    else if (s === "resume") summary[s] = { foregroundToFrameMs: pick(rs, (r) => r.foregroundToFrameMs) };
    else if (s === "idle") summary[s] = { cpuPct: pick(rs, (r) => r.cpuPct), rssMB: pick(rs, (r) => r.rssMB) };
    else summary[s] = {
      frameP50: pick(rs, (r) => r.frameMs.p50), frameP95: pick(rs, (r) => r.frameMs.p95), frameP99: pick(rs, (r) => r.frameMs.p99), frameMax: pick(rs, (r) => r.frameMs.max),
      cpuPct: pick(rs, (r) => r.cpuPct), drawnPerSec: pick(rs, (r) => r.drawnPerSec),
      missedVsyncs: pick(rs, (r) => r.missedVsyncs), worstGapMs: pick(rs, (r) => r.worstGapMs), overBudget: pick(rs, (r) => r.overBudget),
      updateP95: pick(rs, (r) => r.phases.update.p95), prepareMax: pick(rs, (r) => r.phases.prepare.max), encodeP95: pick(rs, (r) => r.phases.encode.p95),
      viewP95: pick(rs, (r) => r.phases.view.p95), drainP95: pick(rs, (r) => r.phases.drain.p95),
      commitToFrameP50: pick(rs, (r) => r.commitToFrameMs.p50), inputToFrameP50: pick(rs, (r) => r.inputToFrameMs?.p50 ?? NaN), inputToFrameP95: pick(rs, (r) => r.inputToFrameMs?.p95 ?? NaN),
      jsLongTasks: pick(rs, (r) => r.jsLongTasks), jsWorstTaskMs: pick(rs, (r) => r.jsWorstTaskMs),
    };
  }
  fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 1));
  console.log(JSON.stringify(summary, null, 1));
}

await main();
