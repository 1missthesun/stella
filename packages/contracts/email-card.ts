import {
  EMAIL_BUCKETS,
  EMAIL_REASONS,
  type EmailBucket,
  type EmailReason,
} from "./backend/email.js";

export const EMAIL_CARD_TYPE = "email";
export const EMAIL_CARD_MAX_ITEMS = 12;

export type EmailCardItem = {
  n: number;
  itemId: string;
  account?: string;
  from: string;
  subject: string;
  line: string;
  bucket: EmailBucket;
  reason: EmailReason;
  messageId: string;
  threadId: string;
  receivedAt: number;
};

export type EmailCard = {
  type: typeof EMAIL_CARD_TYPE;
  cardId: string;
  kind: "urgent" | "summary" | "rule";
  items: EmailCardItem[];
  noiseCount?: number;
  ruleText?: string;
};

const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const parseItem = (value: unknown): EmailCardItem | null => {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const n = finite(raw.n);
  const itemId = text(raw.itemId, 128);
  const messageId = text(raw.messageId, 128);
  const threadId = text(raw.threadId, 128);
  const bucket = EMAIL_BUCKETS.find((entry) => entry === raw.bucket);
  const reason = EMAIL_REASONS.find((entry) => entry === raw.reason) ?? "other";
  if (n === undefined || !itemId || !messageId || !bucket) return null;
  const account = text(raw.account, 320);
  return {
    n,
    itemId,
    ...(account ? { account } : {}),
    from: text(raw.from, 200) || "Unknown sender",
    subject: text(raw.subject, 300) || "(no subject)",
    line: text(raw.line, 300),
    bucket,
    reason,
    messageId,
    threadId: threadId || messageId,
    receivedAt: finite(raw.receivedAt) ?? 0,
  };
};

export const parseEmailCard = (value: unknown): EmailCard | null => {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.type !== EMAIL_CARD_TYPE) return null;
  const kind = raw.kind === "urgent" || raw.kind === "summary" || raw.kind === "rule" ? raw.kind : null;
  const cardId = text(raw.cardId, 128);
  if (!kind || !cardId || !Array.isArray(raw.items)) return null;
  const items = raw.items
    .slice(0, EMAIL_CARD_MAX_ITEMS)
    .map(parseItem)
    .filter((item): item is EmailCardItem => item !== null);
  if (items.length === 0) return null;
  const noiseCount = finite(raw.noiseCount);
  const ruleText = text(raw.ruleText, 600);
  return {
    type: EMAIL_CARD_TYPE,
    cardId,
    kind,
    items,
    ...(noiseCount !== undefined ? { noiseCount } : {}),
    ...(ruleText ? { ruleText } : {}),
  };
};

