export const WAITING_FOR_MAX_CHARS = 200;

const SCHEDULE_GONE_MARK = "[wake: the schedule \"";

export const isScheduleGoneText = (text: string): boolean => text.trimStart().startsWith(SCHEDULE_GONE_MARK);

export const scheduleGoneText = (name: string, change: "removed" | "paused"): string =>
  [
    `${SCHEDULE_GONE_MARK}${name.replace(/\s+/g, " ").trim().slice(0, 120)}" aimed at you was ${change}, so it will not wake you.]`,
    "",
    "You were resumed for this. If you were waiting on it, check directly whether what it was for has happened; if you still need to wait, set up another way to be woken (a background command or monitor that ends when it happens, or a scheduled check aimed at you), or report.",
  ].join("\n");

export const UNLISTED_SCHEDULES_WAKER = "schedules aimed at you (they could not be listed just now)";
export const UNLISTED_WORK_WAKER = "work of yours on this computer that could not be listed just now";
export const isUnlistedWaker = (waker: string): boolean => waker === UNLISTED_SCHEDULES_WAKER || waker === UNLISTED_WORK_WAKER;

export const waitingResultJson = (finalText: string, waitingFor: string, reply?: string, wakers?: readonly string[]): string =>
  JSON.stringify({ finalText, waitingFor, ...(reply ? { reply } : {}), ...(wakers ? { wakers: wakers.slice(0, WAKERS_MAX) } : {}) });

export const WAKERS_MAX = 20;

export const resultWakers = (resultJson: string | null | undefined): string[] | undefined => {
  if (!resultJson?.trim()) return undefined;
  try {
    const parsed = JSON.parse(resultJson) as { wakers?: unknown } | null;
    return parsed && typeof parsed === "object" && Array.isArray(parsed.wakers)
      ? parsed.wakers.filter((waker): waker is string => typeof waker === "string" && waker.trim() !== "").slice(0, WAKERS_MAX)
      : undefined;
  } catch {
    return undefined;
  }
};

export const resultWaitingFor = (resultJson: string | null | undefined): string | undefined => {
  if (!resultJson?.trim()) return undefined;
  try {
    const parsed = JSON.parse(resultJson) as { waitingFor?: unknown } | null;
    return parsed && typeof parsed === "object" && typeof parsed.waitingFor === "string" && parsed.waitingFor.trim()
      ? parsed.waitingFor.trim()
      : undefined;
  } catch {
    return undefined;
  }
};

export const helperStoppedText = (helper: { threadId: string; description: string }): string =>
  [
    `Your helper "${helper.description.replace(/\s+/g, " ").trim().slice(0, 120)}" (thread_id: ${helper.threadId}) was stopped, so no report will come from it, and none of your helpers is still at work.`,
    "Carry on without it: do that part yourself, start another helper, or report what you have. End your turn waiting again only if you are waiting for something else.",
  ].join(" ");

const STARTER_MESSAGE_RE = /<agent-message from="([^"\n]*)" thread_id="([^"\n]*)" relation="started you">/gu;

export const starterMessageSender = (texts: readonly string[]): { label: string; threadId: string } | undefined => {
  let found: { label: string; threadId: string } | undefined;
  for (const text of texts) {
    for (const match of text.matchAll(STARTER_MESSAGE_RE)) found = { label: match[1]!, threadId: match[2]! };
  }
  return found;
};

