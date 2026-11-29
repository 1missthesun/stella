import {
  googleApiEndpoint as endpoint,
  googleApiMethod as method,
  type GoogleOAuthClient,
  type Nullable,
} from "./google-rest.js";

const GMAIL = "https://gmail.googleapis.com/gmail/v1";

export type MessagePartHeader = {
  name?: Nullable<string>;
  value?: Nullable<string>;
};

export type MessagePartBody = {
  attachmentId?: Nullable<string>;
  size?: Nullable<number>;
  data?: Nullable<string>;
};

export type MessagePart = {
  partId?: Nullable<string>;
  mimeType?: Nullable<string>;
  filename?: Nullable<string>;
  headers?: MessagePartHeader[];
  body?: MessagePartBody;
  parts?: MessagePart[];
};

export type Message = {
  id?: Nullable<string>;
  threadId?: Nullable<string>;
  labelIds?: string[];
  snippet?: Nullable<string>;
  historyId?: Nullable<string>;
  internalDate?: Nullable<string>;
  sizeEstimate?: Nullable<number>;
  raw?: Nullable<string>;
  payload?: MessagePart;
};

export type ListMessagesResponse = {
  messages?: Message[];
  nextPageToken?: Nullable<string>;
  resultSizeEstimate?: Nullable<number>;
};

export type Thread = {
  id?: Nullable<string>;
  snippet?: Nullable<string>;
  historyId?: Nullable<string>;
  messages?: Message[];
};

export type Draft = { id?: Nullable<string>; message?: Message };

export type Label = {
  id?: Nullable<string>;
  name?: Nullable<string>;
  type?: Nullable<string>;
  messageListVisibility?: Nullable<string>;
  labelListVisibility?: Nullable<string>;
  [field: string]: unknown;
};

export type ListLabelsResponse = { labels?: Label[] };

type LabelChanges = { addLabelIds?: string[]; removeLabelIds?: string[] };

export type MessagesListParams = {
  userId: string;
  q?: string;
  maxResults?: number;
  pageToken?: string;
  labelIds?: string[];
  includeSpamTrash?: boolean;
};

export type ThreadsGetParams = {
  userId: string;
  id: string;
  format?: string;
  metadataHeaders?: string[];
};

const USER_KEYS = ["userId"];
const ITEM_KEYS = ["userId", "id"];
const ITEM_PATH_KEYS = ["id", "userId"];

export const createGmailApi = (client: GoogleOAuthClient) => ({
  users: {
    messages: {
      list: endpoint<MessagesListParams, ListMessagesResponse>(
        client,
        method("GET", `${GMAIL}/users/{userId}/messages`, USER_KEYS),
      ),
      get: endpoint<{ userId: string; id: string; format?: string }, Message>(
        client,
        method("GET", `${GMAIL}/users/{userId}/messages/{id}`, ITEM_KEYS, ITEM_PATH_KEYS),
      ),
      modify: endpoint<{ userId: string; id: string; requestBody: LabelChanges }, Message>(
        client,
        method(
          "POST",
          `${GMAIL}/users/{userId}/messages/{id}/modify`,
          ITEM_KEYS,
          ITEM_PATH_KEYS,
        ),
      ),
      batchModify: endpoint<
        { userId: string; requestBody: LabelChanges & { ids: string[] } },
        unknown
      >(client, method("POST", `${GMAIL}/users/{userId}/messages/batchModify`, USER_KEYS)),
      send: endpoint<{ userId: string; requestBody: Message }, Message>(
        client,
        method("POST", `${GMAIL}/users/{userId}/messages/send`, USER_KEYS),
      ),
      attachments: {
        get: endpoint<{ userId: string; messageId: string; id: string }, MessagePartBody>(
          client,
          method(
            "GET",
            `${GMAIL}/users/{userId}/messages/{messageId}/attachments/{id}`,
            ["userId", "messageId", "id"],
            ["id", "messageId", "userId"],
          ),
        ),
      },
    },
    threads: {
      get: endpoint<ThreadsGetParams, Thread>(
        client,
        method("GET", `${GMAIL}/users/{userId}/threads/{id}`, ITEM_KEYS, ITEM_PATH_KEYS),
      ),
      modify: endpoint<{ userId: string; id: string; requestBody: LabelChanges }, Thread>(
        client,
        method(
          "POST",
          `${GMAIL}/users/{userId}/threads/{id}/modify`,
          ITEM_KEYS,
          ITEM_PATH_KEYS,
        ),
      ),
    },
    drafts: {
      create: endpoint<{ userId: string; requestBody: Draft }, Draft>(
        client,
        method("POST", `${GMAIL}/users/{userId}/drafts`, USER_KEYS),
      ),
      send: endpoint<{ userId: string; requestBody: Draft }, Message>(
        client,
        method("POST", `${GMAIL}/users/{userId}/drafts/send`, USER_KEYS),
      ),
    },
    labels: {
      list: endpoint<{ userId: string }, ListLabelsResponse>(
        client,
        method("GET", `${GMAIL}/users/{userId}/labels`, USER_KEYS),
      ),
      create: endpoint<{ userId: string; requestBody: Label }, Label>(
        client,
        method("POST", `${GMAIL}/users/{userId}/labels`, USER_KEYS),
      ),
    },
  },
});

export type GmailApi = ReturnType<typeof createGmailApi>;
