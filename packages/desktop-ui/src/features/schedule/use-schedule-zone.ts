import { useEffect } from "react";
import { deviceTimeZone } from "@stella/contracts/schedule-zone";
import { backendClient } from "@/platform/backend/backend-client";
import { useAuthSessionState } from "@/global/auth/hooks/use-auth-session-state";

const RECHECK_MS = 15 * 60_000;
const FIRST_REPORT_WAIT_MS = 5_000;

export const useReportTimeZone = (): void => {
  const { hasConnectedAccount } = useAuthSessionState();

  useEffect(() => {
    if (!hasConnectedAccount) return;
    let reported: string | null = null;
    const report = () => {
      const timeZone = deviceTimeZone();
      if (!timeZone || timeZone === reported) return;
      reported = timeZone;
      void backendClient.call("schedules.reportZone", { timeZone, source: "computer" }).catch(() => {
        reported = null;
      });
    };
    // The first time zone lookup loads the zone data (tens of ms on a slow machine), so the
    // first report waits until the app is idle instead of holding up its first screen.
    const first =
      typeof window.requestIdleCallback === "function"
        ? window.requestIdleCallback(report, { timeout: FIRST_REPORT_WAIT_MS })
        : null;
    const firstTimer = first === null ? window.setTimeout(report, 0) : null;
    const timer = window.setInterval(report, RECHECK_MS);
    window.addEventListener("focus", report);
    return () => {
      if (first !== null) window.cancelIdleCallback(first);
      if (firstTimer !== null) window.clearTimeout(firstTimer);
      window.clearInterval(timer);
      window.removeEventListener("focus", report);
    };
  }, [hasConnectedAccount]);
};

export function ScheduleZoneReporter() {
  useReportTimeZone();
  return null;
}
