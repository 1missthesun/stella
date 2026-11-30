export const EMAIL_PAGE_CANVAS = "email";

export type EmailPageSection = "needs_you" | "handled" | "waiting";
export const EMAIL_PAGE_SECTIONS: readonly EmailPageSection[] = ["needs_you", "handled", "waiting"];

export type EmailPageThread = { account: string; thread: string };

export type EmailPageItem = {
  id: string;
  section: EmailPageSection;
  title: string;
  gist: string;
  detail?: string;
  draft?: string;
  draftId?: string;
  action?: string;
  from?: string;
  count?: number;
  threads?: EmailPageThread[];
  urgent?: boolean;
  at: number;
  mailAt?: number;
};

export type EmailPageIgnored = {
  count: number;
  gist?: string;
  senders?: { name: string; count: number }[];
};

export type EmailPage = {
  items: EmailPageItem[];
  ignored: EmailPageIgnored;
  readAt?: number;
  updatedAt: number;
};

export type EmailPageView = {
  enabled: boolean;
  accounts: string[];
  page: EmailPage;
  unread: number;
  nextReadAt?: number;
};

export const emptyEmailPage = (now: number): EmailPage => ({ items: [], ignored: { count: 0 }, updatedAt: now });

export const EMAIL_PAGE_LIMITS = {
  items: 40,
  title: 140,
  gist: 600,
  detail: 4_000,
  draft: 10_000,
  action: 32,
  from: 160,
  threads: 12,
  senders: 12,
} as const;

const ITEM_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/u;

const line = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, max) : "";
const block = (value: unknown, max: number): string =>
  typeof value === "string" ? value.replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/gu, "").trim().slice(0, max) : "";

export type EmailPageItemUpdate = { id: string } & Partial<Record<keyof Omit<EmailPageItem, "id" | "at" | "mailAt">, unknown>>;

export type EmailPageUpdate = {
  items?: EmailPageItemUpdate[];
  remove?: string[];
  ignored?: { count?: unknown; gist?: unknown; senders?: unknown } | null;
  readAt?: number;
};

const threadsOf = (value: unknown): EmailPageThread[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const out: EmailPageThread[] = [];
  for (const entry of value) {
    const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const account = line(record?.account, 320).toLowerCase();
    const thread = line(record?.thread, 128);
    if (account && /^[A-Za-z0-9_-]+$/u.test(thread)) out.push({ account, thread });
    if (out.length >= EMAIL_PAGE_LIMITS.threads) break;
  }
  return out;
};

export const applyEmailPageUpdate = (
  page: EmailPage,
  update: EmailPageUpdate,
  now: number,
): { page: EmailPage; problems: string[]; newlyUrgent: EmailPageItem[] } => {
  const problems: string[] = [];
  const byId = new Map(page.items.map((item) => [item.id, item] as const));
  const newlyUrgent: EmailPageItem[] = [];
  for (const id of update.remove ?? []) {
    if (typeof id === "string" && !byId.delete(id)) problems.push(`There is no item ${id} to remove.`);
  }
  for (const raw of update.items ?? []) {
    const id = typeof raw?.id === "string" ? raw.id.trim() : "";
    if (!ITEM_ID_RE.test(id)) {
      problems.push(`Item id ${JSON.stringify(id)} must be lowercase letters, digits and '-', up to 48.`);
      continue;
    }
    const before = byId.get(id);
    const has = (key: string) => Object.prototype.hasOwnProperty.call(raw, key);
    const section = has("section")
      ? EMAIL_PAGE_SECTIONS.find((entry) => entry === raw.section)
      : before?.section;
    const title = has("title") ? line(raw.title, EMAIL_PAGE_LIMITS.title) : (before?.title ?? "");
    const gist = has("gist") ? block(raw.gist, EMAIL_PAGE_LIMITS.gist) : (before?.gist ?? "");
    if (!section || !title || !gist) {
      problems.push(`Item ${id} needs a section (needs_you, handled or waiting), a title and a gist.`);
      continue;
    }
    const pick = <T>(key: keyof EmailPageItem, read: (value: unknown) => T | undefined): T | undefined =>
      has(key) ? read(raw[key as keyof typeof raw]) : (before?.[key] as T | undefined);
    const detail = pick("detail", (value) => block(value, EMAIL_PAGE_LIMITS.detail) || undefined);
    const draft = pick("draft", (value) => block(value, EMAIL_PAGE_LIMITS.draft) || undefined);
    const draftId = pick("draftId", (value) => line(value, 128) || undefined);
    const action = pick("action", (value) => {
      const text = line(value, 200);
      if (!text || /^(?:none|n\/a|no action(?: needed)?|nothing)\.?$/iu.test(text)) return undefined;
      if (text.length > EMAIL_PAGE_LIMITS.action) {
        problems.push(`Item ${id}'s action "${text}" is too long for its button: 2 to 4 words ("Send reply", "Pay it", "Confirm 7:30").`);
        return undefined;
      }
      return text;
    });
    const from = pick("from", (value) => line(value, EMAIL_PAGE_LIMITS.from) || undefined);
    const count = pick("count", (value) =>
      typeof value === "number" && Number.isFinite(value) && value > 1 ? Math.min(Math.round(value), 100_000) : undefined,
    );
    const threads = pick("threads", (value) => {
      const list = threadsOf(value);
      return list && list.length > 0 ? list : undefined;
    });
    const urgent = section === "needs_you" && pick("urgent", (value) => (value === true ? true : undefined)) === true;
    const item: EmailPageItem = {
      id,
      section,
      title,
      gist,
      ...(detail ? { detail } : {}),
      ...(draft ? { draft } : {}),
      ...(draftId ? { draftId } : {}),
      ...(action ? { action } : {}),
      ...(from ? { from } : {}),
      ...(count ? { count } : {}),
      ...(threads ? { threads } : {}),
      ...(urgent ? { urgent: true } : {}),
      ...(before?.mailAt ? { mailAt: before.mailAt } : {}),
      at: now,
    };
    if (urgent && !before?.urgent) newlyUrgent.push(item);
    byId.delete(id);
    byId.set(id, item);
  }
  let items = [...byId.values()];
  if (items.length > EMAIL_PAGE_LIMITS.items) {
    const keep = new Set(
      [...items]
        .sort((a, b) => (a.section === "needs_you" ? 0 : 1) - (b.section === "needs_you" ? 0 : 1) || b.at - a.at)
        .slice(0, EMAIL_PAGE_LIMITS.items)
        .map((item) => item.id),
    );
    problems.push(`The page holds ${EMAIL_PAGE_LIMITS.items} items; the oldest handled and waiting ones were dropped.`);
    items = items.filter((item) => keep.has(item.id));
  }
  let ignored = page.ignored;
  if (update.ignored) {
    const count = typeof update.ignored.count === "number" && update.ignored.count >= 0 ? Math.round(update.ignored.count) : ignored.count;
    const gist = Object.prototype.hasOwnProperty.call(update.ignored, "gist")
      ? line(update.ignored.gist, 300) || undefined
      : ignored.gist;
    const senders = Array.isArray(update.ignored.senders)
      ? update.ignored.senders
          .map((entry) => {
            const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
            return { name: line(record.name, 120), count: typeof record.count === "number" ? Math.max(1, Math.round(record.count)) : 1 };
          })
          .filter((entry) => entry.name)
          .slice(0, EMAIL_PAGE_LIMITS.senders)
      : ignored.senders;
    ignored = { count, ...(gist ? { gist } : {}), ...(senders && senders.length ? { senders } : {}) };
  }
  return {
    page: {
      items,
      ignored,
      ...(update.readAt ? { readAt: update.readAt } : page.readAt ? { readAt: page.readAt } : {}),
      updatedAt: now,
    },
    problems,
    newlyUrgent,
  };
};

export const EMAIL_HANDLED_SHOWN_MS = 3 * 24 * 60 * 60_000;

const stillShown = (item: EmailPageItem, now: number): boolean =>
  item.section !== "handled" || typeof item.at !== "number" || now - item.at < EMAIL_HANDLED_SHOWN_MS;

export const readEmailPage = (json: string | null | undefined, now: number): EmailPage => {
  if (!json) return emptyEmailPage(now);
  try {
    const parsed = JSON.parse(json) as Partial<EmailPage>;
    return {
      items: Array.isArray(parsed.items) ? parsed.items.filter((item) => stillShown(item, now)) : [],
      ignored: parsed.ignored && typeof parsed.ignored === "object" ? parsed.ignored : { count: 0 },
      ...(typeof parsed.readAt === "number" ? { readAt: parsed.readAt } : {}),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : now,
    };
  } catch {
    return emptyEmailPage(now);
  }
};

export const describeEmailPage = (page: EmailPage): string => {
  if (page.items.length === 0 && page.ignored.count === 0) return "The Email page is empty.";
  const lines = EMAIL_PAGE_SECTIONS.flatMap((section) => {
    const items = page.items.filter((item) => item.section === section);
    return items.length === 0
      ? []
      : [
          `${section}:`,
          ...items.map(
            (item) =>
              `- ${item.id}${item.urgent ? " (urgent)" : ""}: ${item.title} — ${item.gist}${item.action ? ` [button: ${item.action}]` : ""}${item.draft ? ` [draft reply${item.draftId ? ` ${item.draftId}` : ""}]` : ""}`,
          ),
        ];
  });
  return [
    "The Email page now:",
    ...lines,
    `ignored: ${page.ignored.count}${page.ignored.gist ? ` (${page.ignored.gist})` : ""}`,
  ].join("\n");
};

export const EMAIL_PAGE_CHECK_ACTION = "check";

export const gmailThreadUrl = (thread: EmailPageThread): string =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(thread.account)}#all/${encodeURIComponent(thread.thread)}`;

