/// <reference path="./natives.d.ts" />
// Dev-only (STELLA_REPLAY=1): the chat socket is answered from a file instead of the backend, so
// a real conversation's records can be played back into the app at the pace they arrived (or
// faster) without signing in to its account or writing anything anywhere. Everything else (sign-in,
// views, Drive) still talks to the backend the build points at.
//
// Documents/replay.json: { epoch, title, records: JournalRecord[] (ascending seq) }.
// Launch environment:
//   STELLA_REPLAY_START   how many of the records have "already happened" when the app opens (default: half)
//   STELLA_REPLAY_SPEED   time compression for the rest (default 20)
//   STELLA_REPLAY_MAX_GAP longest pause between two records, ms after compression (default 1500)
//   STELLA_REPLAY_AGENTS  running background agents the chat reports (default 4)
//   STELLA_REPLAY_BACKFILL_MS how long a request for older records takes to answer (default 60)
//   STELLA_REPLAY_WINDOW  how many of the newest records a fresh open gets (default 100, the hub's)
// `globalThis.__stellaReplay` = { pause(), resume(), burst(n), state(), events() } for the debug driver.

type Rec = { seq: number; kind: string; createdAtMs?: number; turnId?: string; role?: string; payload?: any };
type File = { epoch: number; title: string; records: Rec[] };

const INITIAL_WINDOW = 100;
const BACKFILL_CHUNK = 200;

export function installReplay() {
  const g = globalThis as any;
  const env = __native.env.env as Record<string, string | undefined>;
  const text = __native.readText(`${__native.env.documents}/replay.json`);
  if (!text) {
    console.warn("[replay] no Documents/replay.json; the chat socket stays real");
    return;
  }
  const file = JSON.parse(text) as File;
  const records = file.records;
  const num = (v: string | undefined, d: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);
  const speed = Math.max(0.1, num(env.STELLA_REPLAY_SPEED, 20));
  const maxGap = num(env.STELLA_REPLAY_MAX_GAP, 1500);
  const agentCount = num(env.STELLA_REPLAY_AGENTS, 4);
  const backfillMs = Math.max(0, num(env.STELLA_REPLAY_BACKFILL_MS, 60));
  const initialWindow = Math.max(1, num(env.STELLA_REPLAY_WINDOW, INITIAL_WINDOW));
  // What the socket was asked and answered, with times, for measuring how the chat pages
  // (`__stellaReplay.events()`).
  const events: object[] = [];
  let next = Math.max(1, Math.min(records.length, Math.round(num(env.STELLA_REPLAY_START, records.length / 2))));
  let paused = env.STELLA_REPLAY_PAUSED === "1";
  let sent = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const live = new Set<ReplaySocket>();
  const Real = g.WebSocket;
  const head = () => records[next - 1]!.seq;
  const floor = records[0]!.seq;
  const bySeq = (from: number, to: number) => records.filter((r) => r.seq >= from && r.seq <= to && r.seq <= head());

  const agents = () =>
    Array.from({ length: agentCount }, (_, i) => ({
      agentId: `replay-agent-${i + 1}`,
      title: ["Mobile Rune scroll parity", "Stella release", "Neon perf pass", "Marketing", "League practice", "AnimeAPI"][i % 6],
      status: "running",
      createdAtMs: Date.now() - 3_600_000,
      updatedAtMs: Date.now(),
    }));

  const broadcast = (frame: object) => {
    const data = JSON.stringify(frame);
    for (const s of live) s._deliver(data);
  };

  /** The live tool frames a turn's tool results had before they were journaled. */
  const toolFramesFor = (r: Rec): object[] => {
    if (r.kind !== "message" || r.role !== "toolResult" || !r.turnId) return [];
    const p = r.payload ?? {};
    if (typeof p.toolCallId !== "string" || typeof p.toolName !== "string") return [];
    return [
      { type: "tool", turnId: r.turnId, toolCallId: p.toolCallId, name: p.toolName, phase: "start" },
      { type: "tool", turnId: r.turnId, toolCallId: p.toolCallId, name: p.toolName, phase: "end", isError: !!p.isError },
    ];
  };

  const step = () => {
    timer = null;
    if (paused || next >= records.length) return;
    // Records made in the same instant go out together, as the hub broadcasts a turn's last ones.
    const at = records[next]!.createdAtMs ?? 0;
    do {
      const r = records[next]!;
      for (const f of toolFramesFor(r)) broadcast(f);
      next += 1;
      sent += 1;
      broadcast({ type: "record", ...r });
    } while (next < records.length && (records[next]!.createdAtMs ?? 0) - at < 5);
    schedule();
  };

  const schedule = () => {
    if (timer || paused || next >= records.length || live.size === 0) return;
    const gap = ((records[next]!.createdAtMs ?? 0) - (records[next - 1]!.createdAtMs ?? 0)) / speed;
    timer = setTimeout(step, Math.max(0, Math.min(maxGap, gap)));
  };

  class ReplaySocket {
    static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
    readonly CONNECTING = 0; readonly OPEN = 1; readonly CLOSING = 2; readonly CLOSED = 3;
    readyState = 0;
    protocol = "stella.v1";
    extensions = "";
    bufferedAmount = 0;
    binaryType = "blob";
    onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null;
    constructor(readonly url: string) {
      setTimeout(() => this.open(), 40);
    }
    private open() {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      live.add(this);
      this.onopen?.({ type: "open" });
      const u = new URL(this.url);
      const since = Number(u.searchParams.get("since") ?? -1);
      const epoch = u.searchParams.get("epoch");
      const sameEpoch = epoch === null || Number(epoch) === file.epoch;
      const resume = sameEpoch && since >= floor - 1 && head() - since <= 300;
      const from = resume ? since + 1 : Math.max(floor, head() - initialWindow + 1);
      const opening = bySeq(from, head());
      const id = decodeURIComponent(u.pathname.split("/")[2] ?? "");
      this._deliver(JSON.stringify({
        type: "ready",
        protocol: Number(u.searchParams.get("protocol") ?? 1),
        conversationId: id,
        epoch: file.epoch,
        headSeq: head(),
        windowStartSeq: opening[0]?.seq ?? head() + 1,
        floorSeq: floor,
        title: file.title,
        activity: "idle",
        authExpiresAtMs: Date.now() + 3_600_000,
        serverTimeMs: Date.now(),
        live: null,
        agents: agents(),
      }));
      for (const r of opening) this._deliver(JSON.stringify({ type: "record", ...r }));
      events.push({ t: Date.now(), ev: "open", n: opening.length });
      console.info(`[replay] socket open: since=${since} head=${head()} opening=${opening.length} left=${records.length - next} speed=${speed}`);
      schedule();
    }
    /** @internal */ _deliver(data: string) {
      if (this.readyState === 1) this.onmessage?.({ type: "message", data });
    }
    send(data: unknown) {
      if (this.readyState !== 1) throw new Error("WebSocket is not open");
      if (data === "ping") {
        setTimeout(() => this._deliver("pong"), 5);
        return;
      }
      let m: any = null;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (m?.type === "backfill") {
        const all = bySeq(m.fromSeq, m.toSeq);
        const chunk = all.slice(0, BACKFILL_CHUNK);
        const reply = { type: "backfill", requestId: m.requestId, fromSeq: m.fromSeq, toSeq: m.toSeq, complete: chunk.length === all.length, records: chunk };
        events.push({ t: Date.now(), ev: "req", from: m.fromSeq, to: m.toSeq });
        setTimeout(() => {
          events.push({ t: Date.now(), ev: "reply", n: chunk.length });
          this._deliver(JSON.stringify(reply));
        }, backfillMs);
      }
    }
    close(code = 1000, reason = "") {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      live.delete(this);
      setTimeout(() => this.onclose?.({ type: "close", code, reason, wasClean: code === 1000 }), 0);
    }
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() { return true; }
  }

  g.WebSocket = function (url: string, protocols?: string | string[]) {
    return /\/conversations\/[^/]+\/socket/.test(String(url)) ? new ReplaySocket(String(url)) : new Real(url, protocols);
  };
  Object.assign(g.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });

  g.__stellaReplay = {
    pause() { paused = true; if (timer) clearTimeout(timer); timer = null; },
    resume() { paused = false; schedule(); },
    /** The next `n` records at once, each as its own frame (what a reconnect's replay does). */
    burst(n: number) {
      for (let i = 0; i < n && next < records.length; i++) {
        const r = records[next]!;
        next += 1;
        sent += 1;
        broadcast({ type: "record", ...r });
      }
    },
    state: () => ({ next, sent, total: records.length, paused, sockets: live.size, head: head() }),
    /** Each open, request for older records and its answer so far, then forgotten. */
    events: () => events.splice(0),
  };
  console.info(`[replay] ${records.length} records, starting at ${next} (seq ${head()}), speed ${speed}`);
}
