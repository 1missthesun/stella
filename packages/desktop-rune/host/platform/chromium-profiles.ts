import { readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromiumFor } from "./chromium";
import type { Session } from "./session";

const EPHEMERAL_PREFIX = "stella-rune-chromium-";
const EPHEMERAL_PROFILE = path.join(os.tmpdir(), `${EPHEMERAL_PREFIX}${process.pid}`);
const contexts = new Map<Session, Promise<string>>();

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };
const removeEphemeralProfile = () => { try { rmSync(EPHEMERAL_PROFILE, { recursive: true, force: true }); } catch {} };

/**
 * The in-memory sessions' Chromium profile lives in the temp folder, which on Linux is usually RAM. It goes when
 * its Chromium exits or the host exits normally; a host that is signalled or killed (a quit, an OOM kill, a crash)
 * leaves its folder behind, so every host, shortly after it starts, deletes this user's folders whose host is gone.
 */
let swept = false;
const sweepDeadProfiles = () => {
  if (swept) return;
  swept = true;
  const uid = process.getuid?.();
  let names: string[];
  try { names = readdirSync(os.tmpdir()).filter((name) => name.startsWith(EPHEMERAL_PREFIX)); } catch { return; }
  for (const name of names) {
    const pid = Number(name.slice(EPHEMERAL_PREFIX.length));
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || alive(pid)) continue;
    const dir = path.join(os.tmpdir(), name);
    try {
      if (uid !== undefined && statSync(dir).uid !== uid) continue;
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  process.once("exit", removeEphemeralProfile);
};
setTimeout(sweepDeadProfiles, 10_000).unref?.();

/** The Chromium profile a session's pages open in: its own on-disk profile, or an in-memory browser context. */
export async function chromiumTargetFor(session: Session): Promise<{ profileDir: string; browserContextId?: string }> {
  const persistent = session.chromiumProfileDir;
  if (persistent) return { profileDir: persistent };
  let context = contexts.get(session);
  if (!context) {
    sweepDeadProfiles();
    context = chromiumFor(EPHEMERAL_PROFILE).then(async (proc) => {
      const { browserContextId } = await proc.send<{ browserContextId: string }>("Target.createBrowserContext", { disposeOnDetach: false });
      proc.once("exit", () => { contexts.delete(session); removeEphemeralProfile(); });
      return browserContextId;
    });
    context.catch(() => contexts.delete(session));
    contexts.set(session, context);
  }
  return { profileDir: EPHEMERAL_PROFILE, browserContextId: await context };
}
