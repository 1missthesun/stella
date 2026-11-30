import type { ViewKind } from "./view-index.js";

export type ConversationSummary = {
  ownerId: string;
  conversationId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  lastPreview?: string;
  lastRole?: string;
  activity?: "idle" | "running";
};

export type OwnerIdentity = {
  ownerId: string;
  ownerGeneration: string;
  isAnonymous: boolean;
};

export type ConversationExport = {
  summary: ConversationSummary;
  records: unknown[];
  truncated: boolean;
};

export type DataExport = {
  exportedAt: number;
  truncated: boolean;
  conversations: ConversationExport[];
};

export type ConversationCalls = {
  "owner.identity": { args: Record<string, never>; result: OwnerIdentity };
  "conversations.bootstrap": {
    args: { clientCreateId?: string; preferConversationId?: string };
    result: OwnerIdentity & { conversationId: string };
  };
  "data.export": { args: Record<string, never>; result: DataExport };
  /** A task's view, or the user's restore of an earlier version, put into the user's chat so every device shows it (`@stella/contracts/view-card`). */
  "conversations.publishView": { args: PublishViewArgs; result: { posted: boolean } };
};

export type PublishViewArgs = {
  conversationId: string;
  agentId: string;
  agentTitle?: string;
  filePath: string;
  slug: string;
  title: string;
  source: string;
  data?: unknown;
  createdAt: number;
  /** A restore (by `VIEW_RESTORE_AUTHOR`): the `createdAt` of the version it brings back. */
  restoredFrom?: number;
  /** Where the task made it to be listed (`ViewIndexRecordArgs.kind`). */
  kind?: ViewKind;
};

export type ConversationViews = {
  "conversations.recent": { args: Record<string, never>; result: ConversationSummary[] };
  "conversations.get": {
    args: { conversationId: string };
    result: ConversationSummary | null;
  };
};

export const RECENT_CONVERSATIONS_LIMIT = 25;
export const CONVERSATION_TITLE_MAX = 56;
export const CONVERSATION_PREVIEW_MAX = 160;
