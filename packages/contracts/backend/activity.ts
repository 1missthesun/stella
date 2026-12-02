// A conversation's activity board: what the orchestrator keeps of the topics in play (`board`), and
// each task's step checklist (`steps`, or Claude Code's own TaskCreate / TaskUpdate / TodoWrite).
// The owner store keeps both per conversation (`activity.*`); every device watches `activity.get`
// and draws it with `presentBoard`, and the orchestrator reads the same through `boardContextBlock`.
// Everything here is pure so the server, the clients and both orchestrators agree on it.

export type BoardState = "needs_you" | "working" | "parked" | "done";

export const BOARD_STATES: readonly BoardState[] = ["needs_you", "working", "parked", "done"];

export const isBoardState = (value: unknown): value is BoardState =>
  typeof value === "string" && (BOARD_STATES as readonly string[]).includes(value);

export const BOARD_LIMITS = {
  maxTitleChars: 60,
  maxNoteChars: 200,
  maxLiveItems: 40,
  maxTasksPerItem: 6,
  maxOpsPerCall: 20,
} as const;

export const STEP_LIMITS = {
  maxSteps: 12,
  maxTextChars: 80,
  maxOutcomeChars: 120,
  maxOpsPerCall: 20,
} as const;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const BOARD_AGING = {
  /** A question left this long sinks below newer ones (it never hides). */
  needsYouSinkMs: 3 * DAY,
  /** A parked topic untouched this long moves to the Older fold… */
  parkedOlderMs: 7 * DAY,
  /** …and this long leaves the board. */
  parkedArchiveMs: 30 * DAY,
  /** Done items show this long, newest few only. */
  doneVisibleMs: DAY,
  doneVisibleCount: 5,
  doneArchiveMs: 7 * DAY,
  /**
   * A working topic with nothing to show it's still running (no task linked, or none of its tasks
   * known anywhere) is taken at its word this long after it was set working, then rests as parked.
   */
  workingUnbackedMs: HOUR,
} as const;

/** One topic on the board, as stored. */
export type BoardItem = {
  /** `b1`, `b2`, … within the conversation; never given to another item, even once this one left. */
  id: string;
  title: string;
  state: BoardState;
  note?: string;
  /** Tasks (thread ids) doing this topic's work. */
  tasks?: string[];
  /** The message the topic came up in, for opening it in focus. */
  seq?: number;
  createdAt: number;
  updatedAt: number;
  /**
   * When work on it last started: added as working, set working again, or given tasks. A linked task
   * that reported after this did the work, even once it took on more (absent: since `createdAt`).
   */
  workingSince?: number;
  /** Goes up by one with every change to the item (absent: never changed since it was added). */
  rev?: number;
};

export type BoardOp =
  | { add: string; state: BoardState; note?: string; tasks?: string[]; seq?: number }
  | { id: string; title?: string; state?: BoardState; note?: string; tasks?: string[]; seq?: number }
  /**
   * Takes the item off the board. A person's Dismiss or Clear done names the item they saw: its
   * `createdAt`, its stored `state` and its `rev` then. If the item under that id moved on since, the
   * drop is refused (`stale`) and nothing changes. `ifDone` (Clear done) also has the board check that
   * the item is done now, its linked tasks read again: one whose task started again stays.
   */
  | { id: string; drop: true; ifCreatedAt?: number; ifState?: BoardState; ifRev?: number; ifDone?: true };

export type BoardOpResult = { id: string; ok: true; added?: boolean; dropped?: boolean } | { id?: string; ok: false; error: string; /** A conditional drop whose item changed since it was shown. */ stale?: true; /** No item has that id (any more). */ missing?: true };

export type StepStatus = "pending" | "in_progress" | "done" | "skipped";

export type TaskStep = {
  /** Stable per task: Claude's task number, or the plan's position. */
  key: string;
  subject: string;
  activeForm?: string;
  status: StepStatus;
  outcome?: string;
};

export type StepOp =
  /** A plan (re)written: steps already done or skipped with the same subject keep their state. */
  | { plan: Array<{ subject: string; activeForm?: string }> }
  /** Step n (1-based) finished; the next pending step starts by itself. */
  | { done: number; outcome?: string }
  | { skip: number }
  /** Claude Code's TaskCreate. */
  | { add: { key: string; subject: string; activeForm?: string } }
  /** Claude Code's TaskUpdate; `deleted` removes the step. */
  | { set: { key: string; status?: StepStatus | "completed" | "deleted"; subject?: string; activeForm?: string; outcome?: string } }
  /** Claude Code's TodoWrite: the whole list. */
  | { todos: Array<{ content: string; activeForm?: string; status: string }> };

/** A linked task's state, as the board needs it. */
export type BoardTaskStatus = {
  status: "running" | "waiting" | "completed" | "failed" | "canceled";
  title?: string;
  /** The first line of its report, when finished. */
  result?: string;
  /** When it finished. */
  finishedAt?: number;
  /**
   * When it last reported, even if it has started on more since (a long-lived task given one topic
   * after another): a topic set working before that report is done.
   */
  reportedAt?: number;
};

export type ActivitySnapshot = {
  items: BoardItem[];
  /** Step checklists per task (thread id). */
  steps: Record<string, { steps: TaskStep[]; updatedAt: number }>;
  /** What the server knows of the linked tasks; a device overlays its own. */
  tasks: Record<string, BoardTaskStatus>;
};

export type ActivityCalls = {
  "activity.board": {
    args: { conversationId: string; ops: BoardOp[]; defaultSeq?: number };
    result: { results: BoardOpResult[]; items: BoardItem[] };
  };
  "activity.steps": {
    args: { conversationId: string; agentId: string; ops: StepOp[] };
    result: { steps: TaskStep[] };
  };
};

export type ActivityViews = {
  "activity.get": { args: { conversationId: string }; result: ActivitySnapshot };
};

const FENCED_CODE_RE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/gmu;
const ESCAPED_RE = /\\([!-/:-@[-`{-~])/gu;
const ESCAPE_BASE = 0xe000;

/** One line of markdown without its markup: block markers at its start, a table row's outer pipes. */
const plainMarkdownLine = (line: string): string =>
  line
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/u, "")
    .replace(/^[ \t]*(?:>[ \t]?)+/u, "")
    .replace(/^[ \t]*#{1,6}(?:[ \t]+|$)/u, "")
    .replace(/^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+/u, "")
    .replace(/^\[[ xX]\][ \t]+/u, "")
    .replace(/[ \t]#+[ \t]*$/u, "")
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/u, "$1")
    .replace(/[ \t]*\|[ \t]*/gu, (bar) => (bar.trim() === "|" ? " · " : bar));

/**
 * Markdown as the plain words a one-line row shows: "**Fixed** the `build`, see [notes](…)" reads
 * "Fixed the build, see notes". Emphasis, code, links, images, headings, quotes, list markers, table
 * pipes and HTML tags go, and so do the markers a clip or a cut-off reply left unmatched; escaped
 * characters (`\*`) stay as written, and so does a lone `*` or `_` inside words (2*3, snake_case).
 * Lines join with spaces.
 */
export const plainLine = (text: string): string => {
  const protectedText = text.replace(ESCAPED_RE, (_, char: string) => String.fromCharCode(ESCAPE_BASE + char.charCodeAt(0)));
  const lines = protectedText.replace(FENCED_CODE_RE, " ").replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gmu, "").split(/\r?\n/u).map(plainMarkdownLine);
  return lines
    .join(" ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/gu, "$1")
    .replace(/<((?:https?|mailto):[^>\s]+)>/giu, "$1")
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/giu, "")
    .replace(/(`+)([^`]*?[^`])\1(?!`)/gu, "$2")
    .replace(/`+/gu, "")
    .replace(/(\*{1,3}|_{1,3})(?=\S)([^*_]*?\S)\1(?![\p{L}\p{N}])/gu, (match, marks: string, inner: string, offset: number, all: string) =>
      marks.startsWith("_") && /[\p{L}\p{N}]/u.test(all[offset - 1] ?? "") ? match : inner,
    )
    .replace(/~~(?=\S)(.*?\S)~~/gu, "$1")
    .replace(/\*{2,}|_{2,}|~{2,}/gu, "")
    .replace(/(^|\s)[*_]+(?=\S)/gu, "$1")
    .replace(/(?<=\S)[*_]+(?=\s|$|[.,;:!?)])/gu, (marks, offset: number, all: string) => (marks.startsWith("_") && /[\p{L}\p{N}]/u.test(all[offset + marks.length] ?? "") ? marks : ""))
    .replace(/[\ue000-\ue07f]/gu, (char) => String.fromCharCode(char.charCodeAt(0) - ESCAPE_BASE))
    .replace(/\s+/gu, " ")
    .trim();
};

const clip = (text: string, max: number): string => {
  const flat = plainLine(text);
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

const cleanTasks = (tasks: unknown): string[] | undefined => {
  if (!Array.isArray(tasks)) return undefined;
  const ids = [...new Set(tasks.filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim().slice(0, 200)))];
  return ids.slice(0, BOARD_LIMITS.maxTasksPerItem);
};

/** The highest `bN` number among these items (0 for none). */
export const boardIdHighWater = (items: readonly Pick<BoardItem, "id">[]): number => {
  let max = 0;
  for (const item of items) {
    const n = /^b(\d+)$/u.exec(item.id)?.[1];
    if (n) max = Math.max(max, Number(n));
  }
  return max;
};

/** Whether a linked task finished this topic's work: it ended, or it reported since the topic was set working. */
const linkedTaskDone = (item: BoardItem, task: BoardTaskStatus): boolean =>
  TERMINAL.has(task.status) || (task.reportedAt !== undefined && task.reportedAt >= (item.workingSince ?? item.createdAt));

/**
 * What the board shows for an item now: its stored state, except a working topic whose linked tasks
 * all finished their work on it (done, or needing the person when one failed). A working topic with
 * nothing behind it (no task linked, or tasks no one knows) rests as parked once
 * `BOARD_AGING.workingUnbackedMs` passed since it was set working. Undefined while a linked task's
 * state isn't known here yet, so whether it's finished can't be told.
 */
export const boardItemShownState = (
  item: BoardItem,
  tasks: Readonly<Record<string, BoardTaskStatus>>,
  now: number,
): BoardState | undefined => {
  if (item.state !== "working") return item.state;
  const unbacked = now - (item.workingSince ?? item.updatedAt) > BOARD_AGING.workingUnbackedMs;
  const ids = item.tasks ?? [];
  if (ids.length === 0) return unbacked ? "parked" : "working";
  let unknown = false;
  let finished = 0;
  let failed = false;
  for (const id of ids) {
    const task = tasks[id];
    if (!task) {
      unknown = true;
      continue;
    }
    if (!linkedTaskDone(item, task)) return "working";
    finished += 1;
    if (task.status === "failed") failed = true;
  }
  if (unknown && !unbacked) return undefined;
  if (finished === 0) return "parked";
  return failed ? "needs_you" : "done";
};

const validSeq = (seq: unknown): number | undefined =>
  typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;

/** Whether an item is past every fold (it leaves the board for good). */
export const boardItemArchived = (item: BoardItem, now: number): boolean =>
  (item.state === "parked" && now - item.updatedAt > BOARD_AGING.parkedArchiveMs) ||
  (item.state === "done" && now - item.updatedAt > BOARD_AGING.doneArchiveMs);

/**
 * Applies the orchestrator's ops to the stored items. Ops apply in order and each reports on its
 * own, so one bad op never loses the rest. Archived items are pruned; a board past its limit drops
 * its oldest done, then parked, items.
 */
export const applyBoardOps = (
  current: readonly BoardItem[],
  ops: readonly unknown[],
  now: number,
  defaultSeq?: number,
  options: {
    /** The highest id number this board ever gave out: new ids start past it, so none is reused. */
    idHighWater?: number;
    /**
     * Whether an item is done now, as the board's owner can tell (its linked tasks read again), for
     * Clear done; null when it can't tell (it doesn't know the tasks). Without it, the stored state.
     */
    doneNow?: (item: BoardItem) => boolean | null;
  } = {},
): { items: BoardItem[]; results: BoardOpResult[]; idHighWater: number } => {
  let items = current.filter((item) => !boardItemArchived(item, now)).map((item) => ({ ...item }));
  let idHighWater = Math.max(options.idHighWater ?? 0, boardIdHighWater(current));
  const results: BoardOpResult[] = [];
  for (const raw of ops.slice(0, BOARD_LIMITS.maxOpsPerCall)) {
    if (!raw || typeof raw !== "object") {
      results.push({ ok: false, error: "Each op is an object." });
      continue;
    }
    const op = raw as Record<string, unknown>;
    if (typeof op.add === "string") {
      const title = clip(op.add, BOARD_LIMITS.maxTitleChars);
      if (!title) {
        results.push({ ok: false, error: "add needs a title." });
        continue;
      }
      if (!isBoardState(op.state)) {
        results.push({ ok: false, error: `add "${title}" needs a state: ${BOARD_STATES.join(", ")}.` });
        continue;
      }
      idHighWater += 1;
      const id = `b${idHighWater}`;
      const tasks = cleanTasks(op.tasks);
      const note = typeof op.note === "string" ? clip(op.note, BOARD_LIMITS.maxNoteChars) : "";
      const seq = validSeq(op.seq) ?? defaultSeq;
      items.push({
        id,
        title,
        state: op.state,
        ...(note ? { note } : {}),
        ...(tasks && tasks.length > 0 ? { tasks } : {}),
        ...(seq !== undefined ? { seq } : {}),
        createdAt: now,
        updatedAt: now,
        ...(op.state === "working" ? { workingSince: now } : {}),
      });
      results.push({ id, ok: true, added: true });
      continue;
    }
    if (typeof op.id !== "string") {
      results.push({ ok: false, error: "An op either adds (`add`) or names an item (`id`)." });
      continue;
    }
    const index = items.findIndex((item) => item.id === op.id);
    if (index < 0) {
      results.push({ id: op.id, ok: false, missing: true, error: `No item ${op.id} on the board.` });
      continue;
    }
    if (op.drop === true) {
      const current = items[index]!;
      if (typeof op.ifCreatedAt === "number" && current.createdAt !== op.ifCreatedAt) {
        results.push({ id: op.id, ok: false, stale: true, error: `${op.id} is a different item now; nothing was dropped.` });
        continue;
      }
      if (op.ifState !== undefined && current.state !== op.ifState) {
        results.push({ id: op.id, ok: false, stale: true, error: `${op.id} is ${current.state} now; nothing was dropped.` });
        continue;
      }
      if (typeof op.ifRev === "number" && (current.rev ?? 0) !== op.ifRev) {
        results.push({ id: op.id, ok: false, stale: true, error: `${op.id} changed since; nothing was dropped.` });
        continue;
      }
      if (op.ifDone === true) {
        const done = options.doneNow ? options.doneNow(current) : current.state === "done";
        if (done !== true) {
          results.push({ id: op.id, ok: false, stale: true, error: `${op.id} isn't done now; nothing was dropped.` });
          continue;
        }
      }
      items = items.filter((_, i) => i !== index);
      results.push({ id: op.id, ok: true, dropped: true });
      continue;
    }
    if (op.state !== undefined && !isBoardState(op.state)) {
      results.push({ id: op.id, ok: false, error: `state is one of ${BOARD_STATES.join(", ")}.` });
      continue;
    }
    const item = items[index]!;
    const title = typeof op.title === "string" ? clip(op.title, BOARD_LIMITS.maxTitleChars) : "";
    const tasks = op.tasks === undefined ? undefined : cleanTasks(op.tasks);
    const seq = validSeq(op.seq);
    const next: BoardItem = {
      ...item,
      ...(title ? { title } : {}),
      ...(isBoardState(op.state) ? { state: op.state } : {}),
      ...(seq !== undefined ? { seq } : {}),
      updatedAt: now,
      rev: (item.rev ?? 0) + 1,
    };
    if (typeof op.note === "string") {
      const note = clip(op.note, BOARD_LIMITS.maxNoteChars);
      if (note) next.note = note;
      else delete next.note;
    }
    if (tasks !== undefined) {
      if (tasks.length > 0) next.tasks = tasks;
      else delete next.tasks;
    }
    // Set working (again), or handed to other tasks: what its tasks reported before is not this work.
    const tasksChanged = tasks !== undefined && (item.tasks ?? []).join("\n") !== tasks.join("\n");
    if (next.state !== "working") delete next.workingSince;
    else if (op.state === "working" || tasksChanged || item.state !== "working") next.workingSince = now;
    items[index] = next;
    results.push({ id: op.id, ok: true });
  }
  if (items.length > BOARD_LIMITS.maxLiveItems) {
    const rank = (item: BoardItem) => (item.state === "done" ? 0 : item.state === "parked" ? 1 : 2);
    const evict = [...items]
      .sort((a, b) => rank(a) - rank(b) || a.updatedAt - b.updatedAt)
      .slice(0, items.length - BOARD_LIMITS.maxLiveItems)
      .map((item) => item.id);
    items = items.filter((item) => !evict.includes(item.id));
  }
  return { items, results, idHighWater };
};

const stepText = (value: unknown, max: number = STEP_LIMITS.maxTextChars): string =>
  typeof value === "string" ? clip(value, max) : "";

const normalizeStatus = (status: unknown): StepStatus | "deleted" | undefined => {
  switch (status) {
    case "pending":
      return "pending";
    case "in_progress":
      return "in_progress";
    case "done":
    case "completed":
      return "done";
    case "skipped":
      return "skipped";
    case "deleted":
      return "deleted";
    default:
      return undefined;
  }
};

/** At most one step runs, and when none does and work is left, the first pending one starts. */
const settleSteps = (steps: TaskStep[]): TaskStep[] => {
  let running = false;
  const settled = steps.map((step) => {
    if (step.status !== "in_progress") return step;
    if (running) return { ...step, status: "pending" as const };
    running = true;
    return step;
  });
  if (!running) {
    const first = settled.findIndex((step) => step.status === "pending");
    if (first >= 0) settled[first] = { ...settled[first]!, status: "in_progress" };
  }
  return settled.slice(0, STEP_LIMITS.maxSteps);
};

/** Applies a task's step ops (its `steps` tool, or Claude Code's own task tools) to its checklist. */
export const applyStepOps = (current: readonly TaskStep[], ops: readonly unknown[]): TaskStep[] => {
  let steps = current.map((step) => ({ ...step }));
  for (const raw of ops.slice(0, STEP_LIMITS.maxOpsPerCall)) {
    if (!raw || typeof raw !== "object") continue;
    const op = raw as Record<string, unknown>;
    if (Array.isArray(op.plan)) {
      const previous = new Map(steps.map((step) => [step.subject.toLowerCase(), step]));
      steps = op.plan
        .map((entry, index): TaskStep | undefined => {
          const e = (entry ?? {}) as Record<string, unknown>;
          const subject = stepText(typeof entry === "string" ? entry : e.subject);
          if (!subject) return undefined;
          const activeForm = stepText(e.activeForm);
          const before = previous.get(subject.toLowerCase());
          const kept = before && (before.status === "done" || before.status === "skipped") ? before : undefined;
          return {
            key: String(index + 1),
            subject,
            ...(activeForm ? { activeForm } : {}),
            status: kept?.status ?? "pending",
            ...(kept?.outcome ? { outcome: kept.outcome } : {}),
          };
        })
        .filter((step): step is TaskStep => step !== undefined)
        .slice(0, STEP_LIMITS.maxSteps);
      // A new plan's first open step is what runs next.
      steps = settleSteps(steps.map((step) => (step.status === "in_progress" ? { ...step, status: "pending" } : step)));
      continue;
    }
    if (typeof op.done === "number" || typeof op.skip === "number") {
      const n = (typeof op.done === "number" ? op.done : op.skip) as number;
      const index = Math.trunc(n) - 1;
      const step = steps[index];
      if (!step) continue;
      const outcome = stepText(op.outcome, STEP_LIMITS.maxOutcomeChars);
      steps[index] = {
        ...step,
        status: typeof op.done === "number" ? "done" : "skipped",
        ...(outcome ? { outcome } : {}),
      };
      if (steps.some((s, i) => i !== index && s.status === "in_progress")) continue;
      const next = steps.findIndex((s, i) => i > index && s.status === "pending");
      const fallback = next >= 0 ? next : steps.findIndex((s) => s.status === "pending");
      if (fallback >= 0) steps[fallback] = { ...steps[fallback]!, status: "in_progress" };
      continue;
    }
    if (op.add && typeof op.add === "object") {
      const add = op.add as Record<string, unknown>;
      const subject = stepText(add.subject);
      const key = typeof add.key === "string" && add.key ? add.key.slice(0, 40) : String(steps.length + 1);
      if (!subject || steps.length >= STEP_LIMITS.maxSteps) continue;
      const activeForm = stepText(add.activeForm);
      steps = steps.filter((step) => step.key !== key);
      steps.push({ key, subject, ...(activeForm ? { activeForm } : {}), status: "pending" });
      continue;
    }
    if (op.set && typeof op.set === "object") {
      const set = op.set as Record<string, unknown>;
      const key = typeof set.key === "string" ? set.key : undefined;
      const index = key === undefined ? -1 : steps.findIndex((step) => step.key === key);
      if (index < 0) continue;
      const status = normalizeStatus(set.status);
      if (status === "deleted") {
        steps = steps.filter((_, i) => i !== index);
        continue;
      }
      const subject = stepText(set.subject);
      const activeForm = stepText(set.activeForm);
      const outcome = stepText(set.outcome, STEP_LIMITS.maxOutcomeChars);
      steps[index] = {
        ...steps[index]!,
        ...(status ? { status } : {}),
        ...(subject ? { subject } : {}),
        ...(activeForm ? { activeForm } : {}),
        ...(outcome ? { outcome } : {}),
      };
      continue;
    }
    if (Array.isArray(op.todos)) {
      steps = op.todos
        .map((entry, index): TaskStep | undefined => {
          const e = (entry ?? {}) as Record<string, unknown>;
          const subject = stepText(e.content ?? e.subject);
          if (!subject) return undefined;
          const activeForm = stepText(e.activeForm);
          const status = normalizeStatus(e.status);
          return {
            key: String(index + 1),
            subject,
            ...(activeForm ? { activeForm } : {}),
            status: status && status !== "deleted" ? status : "pending",
          };
        })
        .filter((step): step is TaskStep => step !== undefined)
        .slice(0, STEP_LIMITS.maxSteps);
      continue;
    }
  }
  // Claude's own updates say exactly which step runs; only a plan's own ops start the next by themselves.
  const running = steps.filter((step) => step.status === "in_progress").length;
  return running > 1 ? settleSteps(steps) : steps.slice(0, STEP_LIMITS.maxSteps);
};

export const stepProgress = (steps: readonly TaskStep[]): { done: number; total: number; current?: TaskStep } => {
  const total = steps.filter((step) => step.status !== "skipped").length;
  const done = steps.filter((step) => step.status === "done").length;
  const current = steps.find((step) => step.status === "in_progress");
  return { done, total, ...(current ? { current } : {}) };
};

/**
 * A finished task's checklist as it shows: a step still marked running when its task ended (the
 * task never ticked it off) rests as not done rather than spinning on.
 */
export const settleFinishedSteps = (steps: readonly TaskStep[]): readonly TaskStep[] =>
  steps.some((step) => step.status === "in_progress") ? steps.map((step) => (step.status === "in_progress" ? { ...step, status: "pending" } : step)) : steps;

/** Whether a linked task has ended (done, failed or stopped). */
export const boardTaskFinished = (task: BoardTaskStatus | undefined): boolean => task !== undefined && TERMINAL.has(task.status);

/** What a checklist is on now ("Running the tests"), undefined between steps or without one. */
export const currentStepText = (steps: readonly TaskStep[] | undefined): string | undefined => {
  const current = steps?.find((step) => step.status === "in_progress");
  const text = current ? plainLine(current.activeForm ?? current.subject) : "";
  return text || undefined;
};

/** Words that say a state or fill a sentence rather than carry what happened. */
const FILLER_WORDS = new Set(
  (
    "a an and the to of in on for with at by from as is it its this that be now so " +
    "no not yet later before after until you your yes answer reply ask asked asking await awaiting decision " +
    "done finish finished complete completed parked park working work started start starting begin began " +
    "background task tasks running run ran wait waiting step steps checklist all keep keeps kept " +
    "one two three four five six seven eight nine ten each every total"
  ).split(" "),
);

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}/]+/u).filter((word) => word.length > 0);
const stem = (word: string): string =>
  word
    .replace(/(?:ing|ed|es|s)$/u, "")
    .replace(/([b-df-hj-np-tv-z])\1$/u, "$1")
    .slice(0, 5);
/** Words an outcome can add without saying anything new. */
const GENERIC_OUTCOME_STEMS = new Set(["completed", "done", "finished", "success", "successfully", "ok", "ran", "run", "worked", "sleep", "slept", "final", "first", "last", "then", "after"].map(stem));

const STATE_PREFIX_RE = /^(?:done|finished|completed|parked|working|started|in progress|waiting|update|outcome|result|summary|status)\s*[:—–-]\s*/iu;

/**
 * A note worth a line under its title: without a leading state ("Done: …"), and only when it says
 * something the title and section don't ("Parked for later, no task started" says nothing).
 */
export const informativeNote = (note: string | undefined, title: string): string | undefined => {
  const trimmed = note?.trim().replace(STATE_PREFIX_RE, "").trim();
  if (!trimmed) return undefined;
  const titleStems = new Set(words(title).map(stem));
  const meaningful = words(trimmed).filter(
    (word) => !FILLER_WORDS.has(word) && !titleStems.has(stem(word)) && !/^[\p{N}/.]+[a-z]{0,3}$/u.test(word) && !GENERIC_OUTCOME_STEMS.has(stem(word)),
  );
  return meaningful.length > 0 ? trimmed : undefined;
};

/** A done step's outcome when it adds to the step's own words ("Count 1" → "Count 1 completed" adds nothing). */
export const stepOutcomeShown = (step: TaskStep): string | undefined => {
  const outcome = step.outcome ? plainLine(step.outcome) : "";
  if (!outcome) return undefined;
  const subjectStems = new Set(words(`${step.subject} ${step.activeForm ?? ""}`).map(stem));
  const novel = words(outcome).filter((word) => {
    // Counts and timings ("3", "25s", "2m") say nothing a step's title doesn't.
    if (/^[\p{N}/.]+[a-z]{0,3}$/u.test(word) || word.length < 3 || FILLER_WORDS.has(word)) return false;
    const root = stem(word);
    return !subjectStems.has(root) && !GENERIC_OUTCOME_STEMS.has(root);
  });
  return novel.length >= 2 ? outcome : undefined;
};

/** One item as the board shows it right now (state after its tasks, aging and folds). */
export type PresentedBoardItem = BoardItem & {
  /** What the board shows, which can differ from what's stored (a finished task makes a working item done). */
  shownState: BoardState;
  shownNote?: string;
  /** Since when it has waited on the user (needs_you). */
  waitingSinceMs?: number;
  /** A parked topic past the first fold. */
  older?: boolean;
};

export type PresentedBoard = {
  needsYou: PresentedBoardItem[];
  working: PresentedBoardItem[];
  parked: PresentedBoardItem[];
  parkedOlder: PresentedBoardItem[];
  done: PresentedBoardItem[];
  /** Done items past the visible ones, newest first. */
  earlierDone: PresentedBoardItem[];
};

const TERMINAL: ReadonlySet<BoardTaskStatus["status"]> = new Set(["completed", "failed", "canceled"]);

/**
 * A task as the account knows it, overlaid with this device's own view. A finish heard from either
 * side stands: a device that missed the end still holds the task as running.
 */
export const mergeBoardTaskStatus = (account: BoardTaskStatus | undefined, local: BoardTaskStatus): BoardTaskStatus =>
  account && TERMINAL.has(account.status) && !TERMINAL.has(local.status) ? { ...local, ...account } : { ...account, ...local };

const REPORT_LABEL_RE = /^(?:outcome|result|status|summary)\s*:\s*/iu;
/** A report's heading line that only names what follows ("Summary", "## Outcome:"). */
const LABEL_ONLY_RE = /^(?:outcome|result|results|status|summary|report|done|update)\s*:?$/iu;
const SUBSTANTIAL_NOTE_CHARS = 16;

/**
 * What a topic whose tasks all finished says: the report's first line when it says something, else
 * the last step's outcome, else the report's line. The note written while it ran ("started …") is
 * stale by then and only the last resort.
 */
const finishedNote = (
  item: BoardItem,
  tasks: Readonly<Record<string, BoardTaskStatus>>,
  steps: ActivitySnapshot["steps"] | undefined,
): string | undefined => {
  // A task that reported on this topic and went on to more work: its result and checklist are that work's.
  const ended = (item.tasks ?? []).filter((id) => boardTaskFinished(tasks[id]));
  const report = firstLine(tasks[ended[0] ?? ""]?.result)?.replace(REPORT_LABEL_RE, "").trim();
  if (report && report.length >= SUBSTANTIAL_NOTE_CHARS) return report;
  const outcomes = ended.flatMap((id) => (steps?.[id]?.steps ?? []).filter((step) => step.status === "done" && step.outcome));
  const lastOutcome = outcomes.at(-1)?.outcome ? plainLine(outcomes.at(-1)!.outcome!) : undefined;
  return lastOutcome || report || undefined;
};

/** A report's first line that says something, as plain text (its markdown and any heading-only lines gone). */
const firstLine = (text: string | undefined): string | undefined => {
  const line = text
    ?.replace(FENCED_CODE_RE, "\n")
    .split(/\r?\n/u)
    .map((l) => plainLine(l))
    .find((l) => l.length > 0 && !LABEL_ONLY_RE.test(l));
  return line ? clip(line, BOARD_LIMITS.maxNoteChars) : undefined;
};

/**
 * The board as it shows now. A working item whose linked tasks have all finished shows as done
 * (its note falls back to the report's first line); one whose task failed shows as needing the
 * user. Questions never hide but sink once old; parked topics fold after a week and leave after a
 * month; done items show for a day, newest few, the rest counted as earlier.
 */
export const presentBoard = (
  items: readonly BoardItem[],
  tasks: Readonly<Record<string, BoardTaskStatus>>,
  now: number,
  steps?: ActivitySnapshot["steps"],
): PresentedBoard => {
  const board: PresentedBoard = { needsYou: [], working: [], parked: [], parkedOlder: [], done: [], earlierDone: [] };
  const doneAll: PresentedBoardItem[] = [];
  for (const item of items) {
    if (boardItemArchived(item, now)) continue;
    let shownState = item.state;
    let shownNote = item.note;
    let finishedAt = item.updatedAt;
    const derived = boardItemShownState(item, tasks, now);
    if (item.state === "working" && derived !== undefined && derived !== "working") {
      const linked = (item.tasks ?? []).map((id) => tasks[id]).filter((task): task is BoardTaskStatus => task !== undefined);
      const failed = linked.find((task) => task.status === "failed");
      if (derived === "parked") {
        // Nothing shows it running: it rests where topics nothing runs on go.
        shownState = "parked";
      } else if (failed) {
        shownState = "needs_you";
        shownNote = `${failed.title ?? "The task"} failed`;
      } else {
        shownState = "done";
        shownNote = finishedNote(item, tasks, steps) ?? item.note;
        finishedAt = Math.max(item.updatedAt, ...linked.map((task) => task.finishedAt ?? task.reportedAt ?? item.updatedAt));
      }
    }
    // Stored text predates plain writes, and a report's line is the agent's markdown: rows show plain text.
    const title = plainLine(item.title) || item.title;
    shownNote = informativeNote(shownNote === undefined ? undefined : plainLine(shownNote), title);
    const presented: PresentedBoardItem = {
      ...item,
      title,
      shownState,
      ...(shownNote ? { shownNote } : {}),
      ...(shownState === "needs_you" ? { waitingSinceMs: item.updatedAt } : {}),
    };
    switch (shownState) {
      case "needs_you":
        board.needsYou.push(presented);
        break;
      case "working":
        board.working.push(presented);
        break;
      case "parked":
        if (now - item.updatedAt > BOARD_AGING.parkedOlderMs) board.parkedOlder.push({ ...presented, older: true });
        else board.parked.push(presented);
        break;
      case "done":
        doneAll.push({ ...presented, updatedAt: finishedAt });
        break;
    }
  }
  const fresh = (item: BoardItem) => now - item.updatedAt <= BOARD_AGING.needsYouSinkMs;
  board.needsYou.sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || b.updatedAt - a.updatedAt);
  board.working.sort((a, b) => b.updatedAt - a.updatedAt);
  board.parked.sort((a, b) => b.updatedAt - a.updatedAt);
  board.parkedOlder.sort((a, b) => b.updatedAt - a.updatedAt);
  doneAll.sort((a, b) => b.updatedAt - a.updatedAt);
  const visibleDone = doneAll.filter((item) => now - item.updatedAt <= BOARD_AGING.doneVisibleMs).slice(0, BOARD_AGING.doneVisibleCount);
  board.done = visibleDone;
  board.earlierDone = doneAll.slice(visibleDone.length);
  return board;
};

export const boardItemCount = (board: PresentedBoard): number =>
  board.needsYou.length + board.working.length + board.parked.length + board.parkedOlder.length + board.done.length;

const CONTEXT_MAX_ITEMS = 12;

/**
 * The board for the orchestrator's context: one line per item, newest first per section, short
 * enough to sit in every turn (~400 tokens at most). Undefined when the board is empty.
 */
export const boardContextBlock = (snapshot: ActivitySnapshot, now: number): string | undefined => {
  const board = presentBoard(snapshot.items, snapshot.tasks, now, snapshot.steps);
  const sections: Array<[string, PresentedBoardItem[]]> = [
    ["needs_you", board.needsYou],
    ["working", board.working],
    ["parked", [...board.parked, ...board.parkedOlder]],
    ["done", board.done],
  ];
  const lines: string[] = [];
  let shown = 0;
  let hidden = 0;
  for (const [state, items] of sections) {
    for (const item of items) {
      if (shown >= CONTEXT_MAX_ITEMS) {
        hidden += 1;
        continue;
      }
      shown += 1;
      const parts = [`${item.id} [${state}${item.shownState !== item.state ? `, stored ${item.state}` : ""}] ${item.title}`];
      if (item.seq !== undefined) parts.push(`#${item.seq}`);
      // Whole days only, so the block stays the same from turn to turn (it sits in the prompt cache).
      const days = Math.floor((now - item.updatedAt) / DAY);
      if (state !== "done" && days >= 1) parts.push(`${days}d`);
      const tasks = (item.tasks ?? []).map((id) => {
        const steps = snapshot.steps[id]?.steps;
        const progress = steps && steps.length > 0 ? stepProgress(steps) : undefined;
        const status = snapshot.tasks[id]?.status;
        return `${id}${status && status !== "running" ? ` ${status}` : ""}${progress ? ` ${progress.done}/${progress.total}` : ""}`;
      });
      if (tasks.length > 0) parts.push(`tasks: ${tasks.join(", ")}`);
      const note = item.note ?? item.shownNote;
      lines.push(`- ${parts.join(" · ")}${note ? ` — ${clip(note, 90)}` : ""}`);
    }
  }
  if (lines.length === 0) return undefined;
  if (hidden > 0) lines.push(`- …${hidden} more`);
  if (board.earlierDone.length > 0) lines.push(`- ${board.earlierDone.length} done earlier (off the board)`);
  return lines.join("\n");
};
