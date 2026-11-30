import { useCallback, useEffect, useRef, useState } from "react";
import {
  piBrainPath,
  type PiBrainRecord,
  type PiBrainResponse,
} from "@stella/contracts/turn-plane/pi-brain";
import { getAuthToken } from "@/global/auth/services/auth-token";
import { backendClient } from "@/platform/backend/backend-client";
import { executionTargetStore, type DesktopExecutionTarget } from "./execution-target-store";

// Where a conversation runs, read and changed through the cloud, for apps without Stella's desktop
// runtime (the phone and the web). It is the same record the desktop picker moves, so every device
// shows one choice, and this app's sends target it explicitly.

const REFRESH_MS = 30_000;
const REQUEST_TIMEOUT_MS = 15_000;

const brainRequest = async (
  httpOrigin: string,
  conversationId: string,
  init?: RequestInit,
): Promise<PiBrainRecord | null> => {
  const token = await getAuthToken({});
  if (!token) throw new Error("Sign in to Stella to choose where Stella runs.");
  const response = await fetch(`${httpOrigin.replace(/\/+$/u, "")}${piBrainPath(conversationId)}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => null)) as (PiBrainResponse & { error?: string }) | null;
  if (!response.ok || !body) {
    throw new Error(body?.error ?? `Where Stella runs could not be read (${response.status}).`);
  }
  return body.record;
};

export const brainRecordTarget = (record: PiBrainRecord | null | undefined): DesktopExecutionTarget =>
  !record
    ? { mode: "automatic" }
    : record.host === "cloud"
      ? { mode: "cloud" }
      : { mode: "device", deviceId: record.deviceId };

export function useCloudConversationBrain(
  conversationId: string | null,
  httpOrigin: string | null,
): {
  record: PiBrainRecord | null | undefined;
  moving: boolean;
  refresh: () => void;
  move: (target: DesktopExecutionTarget, label?: string) => Promise<void>;
} {
  const [state, setState] = useState<{ conversationId: string; record: PiBrainRecord | null } | null>(null);
  const [moving, setMoving] = useState(false);
  const generation = useRef(0);

  const read = useCallback(() => {
    if (!conversationId || !httpOrigin) return;
    const started = generation.current;
    void brainRequest(httpOrigin, conversationId)
      .then((record) => {
        if (generation.current !== started) return;
        setState({ conversationId, record });
        if (record) executionTargetStore.set(brainRecordTarget(record));
      })
      .catch(() => undefined);
  }, [conversationId, httpOrigin]);

  useEffect(() => {
    if (!conversationId || !httpOrigin) return;
    read();
    const refresh = () => {
      if (document.visibilityState === "visible") read();
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [conversationId, httpOrigin, read]);

  const move = useCallback(
    async (target: DesktopExecutionTarget, label?: string): Promise<void> => {
      executionTargetStore.set(target);
      if (target.mode === "automatic" || !conversationId || !httpOrigin) return;
      generation.current += 1;
      setMoving(true);
      try {
        const host =
          target.mode === "cloud"
            ? { host: "cloud" as const }
            : { host: "device" as const, deviceId: target.deviceId, ...(label?.trim() ? { label: label.trim() } : {}) };
        const record = await brainRequest(httpOrigin, conversationId, {
          method: "POST",
          body: JSON.stringify(host),
        });
        setState({ conversationId, record });
        if (record) executionTargetStore.set(brainRecordTarget(record));
        await backendClient
          .call("devices.setBrainHome", { deviceId: target.mode === "device" ? target.deviceId : null })
          .catch(() => undefined);
      } finally {
        setMoving(false);
      }
    },
    [conversationId, httpOrigin],
  );

  return {
    record: state && state.conversationId === conversationId ? state.record : undefined,
    moving,
    refresh: read,
    move,
  };
}
