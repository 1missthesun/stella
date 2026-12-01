// Desktop Rune glass bench: drives a running test copy (scripts/session.ts start --name <run>)
// through one scripted session (at rest, scrolling a long chat, the glass popovers, typing, a
// reply) and records per scenario: frame pacing, the engine's own CPU time, the work asked of the
// GPU and how each frame drew (the engine's recStart/recStop), CPU and wakeups per process role,
// and memory. The work asked of the GPU reads the same on every machine; the real GPU's load and
// power come from a sampler per system (below).
// Usage: RUN=<session name> OUT=<file.json> [ONLY=a,b] [GPU=1] [NO_STREAM=1] bun glass-bench.mjs
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const RUN = process.env.RUN ?? "dp-work";
const OUT = process.env.OUT ?? path.join(os.tmpdir(), `glass-bench-${RUN}.json`);
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
// Where session.ts keeps its runs (scripts/run-dirs.ts).
const RUNS = process.env.STELLA_RUNE_RUNS_DIR?.trim() || (process.platform === "win32" ? os.tmpdir() : process.platform === "linux" && existsSync("/var/tmp") ? "/var/tmp" : "/tmp");
const RUN_DIR = path.join(RUNS, `sr-${RUN}`);
const run = JSON.parse(readFileSync(path.join(RUN_DIR, "run.json"), "utf8"));
const base = `http://127.0.0.1:${run.ctlPort}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (p) => (await fetch(base + p)).json();
const post = async (p, body) => (await fetch(base + p, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) })).json();
const req = (cmd, extra = {}) => post("/control/request", { cmd, ...extra });
const input = (events) => post("/control/input", { events });
const elements = () => get("/control/elements");
const find = async (pred) => (await elements()).find((e) => !e.exiting && pred(e));
const waitFor = async (pred, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const e = await find(pred).catch(() => undefined); if (e) return e; await sleep(40); } throw new Error("timed out waiting for element"); };
const centre = (e) => ({ x: e.rect[0] + e.rect[2] / 2, y: e.rect[1] + e.rect[3] / 2 });
const tapKey = async (key) => { const e = await waitFor((e) => e.key === key); await input([{ type: "tap", ...centre(e) }]); return e; };
const r2 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);

// ---------------------------------------------------------------- the app's processes, per system
// Every process under the engine: { pid, cmd, cpuMs, wakes, pss, anon } (MB; null where a system doesn't say).
const roleOf = (c) => {
  if (c.includes("runtime/worker/entry") || c.includes("runtime-bytecode")) return "runtime";
  if (/stella-engine(\.exe)?/.test(c) && !c.startsWith("bwrap")) return "engine";
  if (/WebKit(Web|Network|GPU)Process|msedgewebview2|com\.apple\.WebKit/.test(c)) return "webview";
  if (/^bun(\.exe)?$/.test(path.basename((c.match(/^"([^"]+)"/)?.[1] ?? c.split(" ")[0] ?? "").replaceAll("\\", "/")))) return "host";
  return "other";
};
const under = (all, root) => { const out = []; const walk = (pid) => { const p = all.get(pid); if (!p || out.includes(p)) return; out.push(p); for (const q of all.values()) if (q.ppid === pid) walk(q.pid); }; walk(root); return out; };

const linux = {
  list(withMemory) {
    const children = (pid) => { const out = []; try { for (const t of readdirSync(`/proc/${pid}/task`)) out.push(...readFileSync(`/proc/${pid}/task/${t}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number)); } catch {} return out; };
    const tree = (pid) => [pid, ...children(pid).flatMap(tree)];
    return tree(run.pids.engine).map((pid) => {
      let cmd = ""; try { cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " "); } catch {}
      // CPU ns and voluntary context switches (wakeups) summed over the process's threads.
      let ns = 0, wakes = 0;
      try { for (const t of readdirSync(`/proc/${pid}/task`)) { ns += Number(readFileSync(`/proc/${pid}/task/${t}/schedstat`, "utf8").split(" ")[0]); wakes += Number(/voluntary_ctxt_switches:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/task/${t}/status`, "utf8"))?.[1] ?? 0); } } catch {}
      let pss = null, anon = null;
      if (withMemory) { try { const s = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"); pss = Number(/^Pss:\s+(\d+)/m.exec(s)?.[1] ?? 0) / 1024; anon = Number(/^Pss_Anon:\s+(\d+)/m.exec(s)?.[1] ?? 0) / 1024; } catch {} }
      return { pid, cmd, cpuMs: ns / 1e6, wakes, pss, anon };
    });
  },
};
const mac = {
  // `ps` time is [[dd-]hh:]mm:ss.cc (10 ms steps); rss in KB. Wakeups aren't in `ps`.
  list() {
    const all = new Map();
    for (const line of spawnSync("ps", ["-axo", "pid=,ppid=,time=,rss=,command="], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const [days, clock] = m[3].includes("-") ? m[3].split("-") : ["0", m[3]];
      const secs = clock.split(":").map(Number).reduce((a, x) => a * 60 + x, 0) + Number(days) * 86400;
      all.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), cmd: m[5], cpuMs: secs * 1000, wakes: null, pss: Number(m[4]) / 1024, anon: null });
    }
    return under(all, run.pids.engine);
  },
};
const win = {
  // Kernel and user time are in 100 ns; working set and private bytes in bytes. Wakeups aren't listed.
  list() {
    const ps = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize,PrivatePageCount,CommandLine,Name | ConvertTo-Json -Compress";
    const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout;
    const all = new Map();
    for (const p of JSON.parse(out || "[]")) all.set(p.ProcessId, { pid: p.ProcessId, ppid: p.ParentProcessId, cmd: p.CommandLine ?? p.Name ?? "", cpuMs: (Number(p.KernelModeTime) + Number(p.UserModeTime)) / 1e4, wakes: null, pss: Number(p.WorkingSetSize) / 1048576, anon: Number(p.PrivatePageCount) / 1048576 });
    return under(all, run.pids.engine);
  },
};
const system = process.platform === "linux" ? linux : process.platform === "darwin" ? mac : win;
const procs = (withMemory = false) => system.list(withMemory).map((p) => ({ ...p, role: roleOf(p.cmd) }));
const snapshot = () => { const out = {}; for (const p of procs()) { const o = (out[p.role] ??= { cpu: 0, wakes: null }); o.cpu += p.cpuMs; if (p.wakes != null) o.wakes = (o.wakes ?? 0) + p.wakes; } return out; };
const memory = () => { const out = {}; for (const p of procs(true)) { const o = (out[p.role] ??= { pss: 0, anon: null }); o.pss += p.pss ?? 0; if (p.anon != null) o.anon = (o.anon ?? 0) + p.anon; } for (const k in out) { out[k].pss = r2(out[k].pss); out[k].anon = r2(out[k].anon); } return out; };

// ---------------------------------------------------------------- the real GPU, sampled 5 times a second (GPU=1)
// Each system's sampler pushes [time, load %, watts or null, memory MB or null]. Linux reads the
// NVIDIA card; macOS and Windows samplers go here (macmon; the GPU Engine counters and the battery).
let gpuSamples = [];
let sampler = null;
if (process.env.GPU === "1" && process.platform === "linux") {
  sampler = spawn("nvidia-smi", ["--query-gpu=utilization.gpu,power.draw,memory.used", "--format=csv,noheader,nounits", "-lms", "200"], { stdio: ["ignore", "pipe", "ignore"] });
  sampler.stdout.on("data", (d) => { for (const l of String(d).split("\n")) { const f = l.split(",").map((x) => Number(x)); if (f.length === 3 && Number.isFinite(f[0])) gpuSamples.push([Date.now(), ...f]); } });
}
const gpuOver = (t0, t1) => { const s = gpuSamples.filter((x) => x[0] >= t0 && x[0] <= t1); if (!s.length) return undefined; const avg = (i) => { const v = s.map((x) => x[i]).filter((x) => x != null); return v.length ? r2(v.reduce((a, x) => a + x, 0) / v.length) : null; }; return { util_pct: avg(1), watts: avg(2), n: s.length }; };
const vramOfEngine = () => {
  if (process.env.GPU !== "1" || process.platform !== "linux") return undefined;
  try { const out = spawnSync("nvidia-smi", ["--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"], { encoding: "utf8" }).stdout; const pids = new Set(procs().map((p) => p.pid)); let mb = 0; for (const l of out.split("\n")) { const [pid, m] = l.split(",").map((x) => Number(x)); if (pids.has(pid)) mb += m; } return mb; } catch { return undefined; }
};

// ---------------------------------------------------------------- recording one scenario
const results = { at: new Date().toISOString(), run: RUN, engine: run.engine, system: process.platform, load: os.loadavg().map((x) => Math.round(x * 100) / 100).join(" "), scenarios: {} };
async function scenario(name, during, { gpuLog = false } = {}) {
  if (ONLY && ![...ONLY].some((o) => name === o || name.startsWith(o + ":") || name.startsWith(o + "_"))) return;
  const stats0 = await get("/stats").catch(() => ({}));
  const before = snapshot();
  await req("recStart", { label: name, gpuLog });
  const t0 = Date.now();
  let extra;
  try { extra = await during(); } catch (e) { extra = { error: String(e) }; }
  const t1 = Date.now();
  const rec = await req("recStop");
  const after = snapshot();
  const stats1 = await get("/stats").catch(() => ({}));
  const secs = (t1 - t0) / 1000;
  const procsOut = {};
  for (const k of Object.keys(after)) {
    const b = before[k] ?? { cpu: 0, wakes: after[k].wakes == null ? null : 0 };
    procsOut[k] = { cpu_ms: r2(after[k].cpu - b.cpu), cpu_pct: r2((after[k].cpu - b.cpu) / 10 / secs), wakes_per_s: after[k].wakes == null || b.wakes == null ? null : r2((after[k].wakes - b.wakes) / secs) };
  }
  // The engine's own reading of its CPU time over the recording is exact on every system.
  if (rec.process_cpu_ms != null) { const ms = rec.process_cpu_ms; const span = Math.max(secs, 0.001); procsOut.engine = { ...(procsOut.engine ?? {}), cpu_ms: r2(ms), cpu_pct: r2(ms / 10 / span) }; }
  const log = rec.gpu_log; delete rec.gpu_log;
  const frames = Math.max(1, rec.frames ?? 0);
  results.scenarios[name] = {
    secs: r2(secs), frames: rec.frames, fps: r2(rec.fps), interval_p50: r2(rec.interval_p50_ms), interval_p95: r2(rec.interval_p95_ms), interval_p99: r2(rec.interval_p99_ms), interval_max: r2(rec.interval_max_ms), over_1_5_frames: rec.over_8_3ms,
    update_p50: r2(rec.update_p50_ms), encode_p50: r2(rec.encode_p50_ms), frame_cpu_p50: r2(rec.frame_cpu_p50_ms), frame_cpu_p95: r2(rec.frame_cpu_p95_ms), frame_cpu_sum: r2(rec.frame_cpu_sum_ms),
    gpu: rec.gpu, real_gpu: gpuOver(t0, t1), procs: procsOut,
    engine_cpu_ms_per_frame: r2((procsOut.engine?.cpu_ms ?? 0) / frames),
    react_commits: (stats1.renders ?? 0) - (stats0.renders ?? 0),
    ...(log ? { gpu_log: log } : {}), ...(extra && typeof extra === "object" ? { extra } : {}),
  };
  const s = results.scenarios[name];
  console.error(`[${name}] ${s.frames} frames ${s.fps} fps, engine ${procsOut.engine?.cpu_pct}% (${s.engine_cpu_ms_per_frame} ms/frame), host ${procsOut.host?.cpu_pct}%, passes/frame ${r2(rec.gpu?.per_frame?.passes)}, copy ${r2(rec.gpu?.per_frame?.copy_mpx)} Mpx/frame, load+clear ${r2((rec.gpu?.per_frame?.load_mpx ?? 0) + (rec.gpu?.per_frame?.clear_mpx ?? 0))} Mpx/frame, submits/frame ${r2(rec.gpu?.per_frame?.submits)}${s.real_gpu ? `, GPU ${s.real_gpu.util_pct}% ${s.real_gpu.watts} W` : ""}, drew ${JSON.stringify(rec.gpu?.drew ?? {})}`);
}

const chatScroll = async () => (await find((e) => /^chat-scroll/.test(e.key ?? "")))?.key;
const PROMPT = "Write a detailed markdown guide (about 700 words) to brewing pour-over coffee: an intro paragraph, a table of 6 grind sizes, three fenced code blocks of pseudo-code timers, bulleted tips and a numbered recipe. Answer directly in the chat, with no tools and no files.";

async function popover(name, key) {
  await scenario(`${name}_open`, async () => { await tapKey(key); await sleep(1200); });
  await scenario(`${name}_rest`, async () => { await sleep(4000); });
  await scenario(`${name}_close`, async () => { await input([{ type: "key", name: "Escape" }]); await sleep(1200); });
  await sleep(400);
}

try {
  await sleep(1500);
  const scroll = await chatScroll();
  // Launch work (entrances, a reply still landing) is over once under 8 frames draw in a second.
  const launchQuiet = Date.now();
  for (let i = 0; i < 40; i++) { await req("recStart", { label: "settle" }); await sleep(1000); const r = await req("recStop"); if ((r.frames ?? 0) < 8) break; }
  results.settled_after_ms = Date.now() - launchQuiet;
  // 1. At rest: the app as it sits open (the composer's caret blinks when its window has focus).
  await scenario("idle", async () => { await sleep(10000); });
  // One frame's passes and copies, listed (a caret blink or a forced redraw).
  await scenario("frame_list", async () => { await sleep(2500); }, { gpuLog: true });
  // 2. Scrolling the long chat under the glass bars.
  if (scroll) {
    await req("scrollTo", { target: scroll, y: "end", spring: 0 });
    await sleep(600);
    for (const n of [1, 2]) {
      await scenario(`scroll:${n}`, async () => { await req("scrollRun", { target: scroll, speed: 2400, dur: 3.5 }); await sleep(4000); });
      await req("scrollTo", { target: scroll, y: "end", spring: 0 });
      await sleep(800);
    }
  }
  // 3. The big glass popovers: opening (the morph), at rest, closing.
  await popover("models", "work-models-button");
  await popover("account", "shell-settings-menu-trigger");
  await popover("activity", "composer-activity-row");
  await popover("schedule", "topbar-schedule-button");
  // 4. Typing in the composer.
  await scenario("typing", async () => {
    const box = await waitFor((e) => e.role === "textbox" && /^composer-input/.test(e.key ?? ""));
    await input([{ type: "tap", ...centre(box) }]);
    for (let i = 0; i < 40; i++) { await input([{ type: "type", text: "abcdefghij"[i % 10] }]); await sleep(80); }
  });
  await input([{ type: "key", name: "a", cmd: true }, { type: "key", name: "Backspace" }]);
  await input([{ type: "key", name: "a", ctrl: true }, { type: "key", name: "Backspace" }]);
  await sleep(500);
  // 5. A streaming reply.
  if (!process.env.NO_STREAM) await scenario("stream", async () => {
    const box = await waitFor((e) => e.role === "textbox" && /^composer-input/.test(e.key ?? ""));
    if (scroll) { await req("scrollTo", { target: scroll, y: "end", spring: 0 }); await sleep(300); }
    await input([{ type: "tap", ...centre(box) }]);
    await input([{ type: "paste", text: PROMPT }]);
    await sleep(200);
    const t0 = Date.now();
    await input([{ type: "key", name: "Enter" }]);
    // The reply has begun once a new assistant row is on screen (the model can think for a while
    // first), and ended once React has committed nothing for 4 s after that.
    const rows = async () => (await elements()).filter((e) => /^chat-row:assistant/.test(e.key ?? "")).map((e) => e.key);
    const had = new Set(await rows());
    let began = 0;
    while (!began && Date.now() - t0 < 90000) { await sleep(200); if ((await rows()).some((k) => !had.has(k))) began = Date.now(); }
    let last = (await get("/stats")).renders ?? 0; let quietSince = Date.now(); let grew = 0;
    while (Date.now() - t0 < 180000) {
      await sleep(250);
      const n = (await get("/stats")).renders ?? 0;
      if (n !== last) { grew += n - last; last = n; quietSince = Date.now(); }
      if (began && Date.now() - quietSince > 4000) break;
    }
    return { wait_ms: began ? began - t0 : null, stream_ms: began ? Date.now() - began - 4000 : null, commits: grew };
  });
  await sleep(1500);
  // 6. Memory once everything has been opened.
  if (!ONLY || ONLY.has("memory")) {
    results.memory = { procs: memory(), gpu: await req("gpuMemory"), vram_mb: vramOfEngine() };
    const m = results.memory;
    console.error(`[memory] engine ${m.procs.engine?.pss} MB, host ${m.procs.host?.pss} MB, runtime ${m.procs.runtime?.pss} MB, textures ${r2(m.gpu.texture_mb)} MB, buffers ${r2(m.gpu.buffer_mb)} MB${m.vram_mb != null ? `, VRAM ${m.vram_mb} MB` : ""}`);
  }
} finally {
  if (sampler) sampler.kill();
  writeFileSync(OUT, JSON.stringify(results, null, 1));
  console.error(`wrote ${OUT}`);
}
