// The JS half of the app's lag recorder (ios/StellaRune/LagRecorder.swift), on in every build.
//
// The recorder watches frames from the main thread and cannot see this one, so every two seconds
// this thread says how it has been: how long it was busy and its longest single task (both timed
// natively around each call into JS, so the promise work a call leaves behind counts), the
// longest it went without answering a 250 ms heartbeat (a stall, whatever the cause), what it
// sent the engine, and how much it holds (elements, timers). An episode's `js` block is made of
// these.
//
// It also carries the recorder's file off the phone: when `lag-log.jsonl` has new lines it goes to
// the signed-in user's own Drive as `Diagnostics/Stella Rune/lag-log-<install>.jsonl`, at most
// every two minutes and when the app leaves the screen. Numbers only; nothing from the chat.
import { stats } from "../../desktop-rune/host/bridge";
import { liveInstances } from "../../desktop-rune/host/reconciler";
import { backendClient } from "@/platform/backend/backend-client";
import { putSignedUpload } from "@stella/contracts/request-deadline";

const REPORT_MS = 2_000;
const BEAT_MS = 250;
const UPLOAD_CHECK_MS = 60_000;
const UPLOAD_GAP_MS = 120_000;
const UPLOADED_KEY = "stella.lag.uploadedRev";
const INSTALL_KEY = "stella.lag.install";

export function installLagReport(): { leaving(): void; setVisible(v: boolean): void } {
  const N = __native;
  const g = globalThis as any;
  if (!N.lagJs || !N.lagRev || !N.lagBusy) return { leaving() {}, setVisible() {} };

  let visible = true;
  let beatDue = N.now() + BEAT_MS;
  let stall = 0;
  setInterval(() => {
    const now = N.now();
    // Timers stop while the app is away; only a late beat on screen is a stall.
    if (visible) stall = Math.max(stall, now - beatDue);
    beatDue = now + BEAT_MS;
  }, BEAT_MS);

  let last = { ...stats };
  setInterval(() => {
    const [busyMs, longestMs, longest, ws] = N.lagBusy!();
    if (visible) {
      const [timers, repeating] = (g.__timerCounts?.() as [number, number] | undefined) ?? [0, 0];
      N.lagJs!(
        JSON.stringify({
          busyMs: Math.round(busyMs),
          longestMs: Math.round(longestMs),
          longest,
          stallMs: Math.round(stall),
          renders: stats.renders - last.renders,
          ops: stats.ops - last.ops,
          bytes: stats.bytes - last.bytes,
          events: stats.events - last.events,
          ws,
          nodes: liveInstances(),
          timers,
          repeating,
        }),
      );
    }
    last = { ...stats };
    stall = 0;
  }, REPORT_MS);

  let uploading = false;
  let uploadedAt = -UPLOAD_GAP_MS;
  const upload = async (leaving: boolean) => {
    const rev = N.lagRev!();
    if (uploading || rev === 0 || String(rev) === N.storageGet(UPLOADED_KEY)) return;
    if (!leaving && N.now() - uploadedAt < UPLOAD_GAP_MS) return;
    const text = N.readText(`${N.env.documents}/lag-log.jsonl`);
    if (!text) return;
    uploading = true;
    try {
      let install = N.storageGet(INSTALL_KEY);
      if (!install) {
        install = [...N.random(4)].map((b) => b.toString(16).padStart(2, "0")).join("");
        N.storageSet(INSTALL_KEY, install);
      }
      const body = new TextEncoder().encode(text);
      const prepared = await backendClient.call("drive.prepareUpload", {
        path: `Diagnostics/Stella Rune/lag-log-${install}.jsonl`,
        sizeBytes: body.byteLength,
        contentType: "application/x-ndjson",
      });
      const response = await putSignedUpload({ url: prepared.uploadUrl, contentType: prepared.contentType, body, label: "Saving the lag log" });
      if (!response.ok) throw new Error(`upload failed (${response.status})`);
      await backendClient.call("drive.finalizeUpload", { path: prepared.path, uploadId: prepared.uploadId, contentType: prepared.contentType, source: "stella-rune-lag-log" });
      N.storageSet(UPLOADED_KEY, String(rev));
      uploadedAt = N.now();
      console.info(`[lag] log saved to Drive at ${prepared.path} (${body.byteLength} bytes, revision ${rev})`);
    } catch (e) {
      // Signed out, offline or a full Drive: the file stays on the phone and goes up next time.
      console.info(`[lag] log not saved to Drive: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      uploading = false;
    }
  };
  setInterval(() => void upload(false), UPLOAD_CHECK_MS);

  return {
    /** The app is leaving the screen: save what is new now. */
    leaving() {
      void upload(true);
    },
    setVisible(v: boolean) {
      visible = v;
      beatDue = N.now() + BEAT_MS;
    },
  };
}
