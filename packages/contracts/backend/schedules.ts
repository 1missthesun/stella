import type { LocalCronSchedule } from "../scheduling.js";
import type { ReminderActionResult, ReminderFire } from "../reminders.js";
import type { ScheduleZone, ScheduleZoneSource } from "../schedule-zone.js";

export type ScheduleStatus = "active" | "paused" | "done";

export type ScheduleKind = "reminder" | "task" | "watch";

export type ScheduleRoute = "orchestrator" | "agent";

export const WATCH_SCRIPT_MAX_CHARS = 64_000;
export const WATCH_STATE_MAX_BYTES = 64_000;
export const WATCH_MIN_INTERVAL_MS = 5 * 60_000;

export type WatchCheckResult =
  | { ok: true; found: string; durationMs: number }
  | { ok: false; error: string; durationMs: number };

export type ScheduleRow = {
  scheduleId: string;
  kind: ScheduleKind;
  route: ScheduleRoute;
  targetThreadId?: string;
  once?: boolean;
  lastCheckAt?: number;
  lastFinding?: string;
  conversationId?: string;
  targetDeviceId?: string;
  prompt: string;
  schedule: string;
  zone?: string;
  nextRunAt: number;
  lastRunAt?: number;
  status: ScheduleStatus;
  description: string;
  lastError?: string;
  lastErrorAt?: number;
  computerOnly?: true;
  waitingSince?: number;
  createdAt: number;
  updatedAt: number;
};

export type ScheduleToolResult = {
  ok: boolean;
  replayed: boolean;
  schedule?: ScheduleRow;
  check?: WatchCheckResult;
  removed?: boolean;
  schedules: ScheduleRow[];
};

export type ScheduleCalls = {
  "schedules.create": {
    args: {
      requestId: string;
      kind?: ScheduleKind;
      prompt: string;
      schedule: LocalCronSchedule;
      description?: string;
      conversationId?: string;
      targetDeviceId?: string;
      route?: ScheduleRoute;
      targetThreadId?: string;
      script?: string;
      once?: boolean;
      createdByThreadId?: string;
    };
    result: ScheduleRow & { check?: WatchCheckResult };
  };
  "schedules.tellStella": {
    args: { conversationId: string; noteId: string; text: string };
    result: { queued: boolean };
  };
  "schedules.update": {
    args: {
      requestId: string;
      scheduleId: string;
      prompt?: string;
      schedule?: LocalCronSchedule;
      description?: string;
      status?: "active" | "paused";
      route?: ScheduleRoute;
      targetThreadId?: string;
      script?: string;
      once?: boolean;
    };
    result: ScheduleRow & { check?: WatchCheckResult };
  };
  "schedules.remove": {
    args: { requestId: string; scheduleId: string };
    result: null;
  };
  "schedules.runNow": { args: { scheduleId: string }; result: null };
  /**
   * With `requestId` (8-128 of `A-Za-z0-9._:-`) the action applies at most once and replays its first result;
   * `tappedAt` (ms) orders it against other actions on the fire and starts a snooze from the tap.
   */
  "schedules.reminderDone": {
    args: { fireId: string; requestId?: string; tappedAt?: number };
    result: ReminderActionResult;
  };
  "schedules.reminderSnooze": {
    args: { fireId: string; minutes: number; requestId?: string; tappedAt?: number };
    result: ReminderActionResult;
  };
  "schedules.reportZone": {
    args: { timeZone: string; source: ScheduleZoneSource };
    result: ScheduleZone;
  };
};

export type ScheduleViews = {
  "schedules.zone": { args: Record<string, never>; result: ScheduleZone };
  "schedules.list": { args: Record<string, never>; result: ScheduleRow[] };
  "schedules.reminders": { args: Record<string, never>; result: ReminderFire[] };
};
