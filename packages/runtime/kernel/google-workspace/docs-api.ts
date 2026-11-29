import {
  googleApiEndpoint as endpoint,
  googleApiMethod as method,
  type GoogleOAuthClient,
  type Nullable,
} from "./google-rest.js";

const DOCS = "https://docs.googleapis.com/v1";

export type TextStyle = {
  bold?: Nullable<boolean>;
  italic?: Nullable<boolean>;
  underline?: Nullable<boolean>;
  strikethrough?: Nullable<boolean>;
  weightedFontFamily?: { fontFamily?: Nullable<string>; weight?: Nullable<number> };
  link?: { url?: Nullable<string>; [field: string]: unknown };
};

export type ParagraphStyle = {
  namedStyleType?: Nullable<string>;
  [field: string]: unknown;
};

export type PersonProperties = { name?: Nullable<string>; email?: Nullable<string> };

export type RichLinkProperties = {
  title?: Nullable<string>;
  uri?: Nullable<string>;
  mimeType?: Nullable<string>;
};

export type DateElementProperties = {
  displayText?: Nullable<string>;
  timestamp?: Nullable<string>;
  [field: string]: unknown;
};

export type TextRun = {
  content?: Nullable<string>;
  textStyle?: TextStyle;
  suggestedInsertionIds?: string[];
  suggestedDeletionIds?: string[];
  suggestedTextStyleChanges?: Record<string, unknown>;
};

export type ParagraphElement = {
  startIndex?: Nullable<number>;
  endIndex?: Nullable<number>;
  textRun?: TextRun;
  person?: { personProperties?: PersonProperties; [field: string]: unknown };
  richLink?: { richLinkProperties?: RichLinkProperties; [field: string]: unknown };
  dateElement?: {
    dateElementProperties?: DateElementProperties;
    [field: string]: unknown;
  };
  [field: string]: unknown;
};

export type Paragraph = {
  elements?: ParagraphElement[];
  paragraphStyle?: ParagraphStyle;
  suggestedParagraphStyleChanges?: Record<
    string,
    { paragraphStyle?: ParagraphStyle; [field: string]: unknown }
  >;
  [field: string]: unknown;
};

export type TableCell = { content?: StructuralElement[]; [field: string]: unknown };
export type TableRow = { tableCells?: TableCell[]; [field: string]: unknown };
export type Table = { tableRows?: TableRow[]; [field: string]: unknown };

export type StructuralElement = {
  startIndex?: Nullable<number>;
  endIndex?: Nullable<number>;
  paragraph?: Paragraph;
  table?: Table;
  [field: string]: unknown;
};

export type Body = { content?: StructuralElement[] };

export type Tab = {
  tabProperties?: {
    tabId?: Nullable<string>;
    title?: Nullable<string>;
    [field: string]: unknown;
  };
  documentTab?: { body?: Body; [field: string]: unknown };
  childTabs?: Tab[];
};

export type Document = {
  documentId?: Nullable<string>;
  title?: Nullable<string>;
  body?: Body;
  tabs?: Tab[];
  [field: string]: unknown;
};

export type Range = {
  startIndex?: Nullable<number>;
  endIndex?: Nullable<number>;
  tabId?: Nullable<string>;
};

export type Location = { index?: Nullable<number>; tabId?: Nullable<string> };

export type Request = {
  insertText?: { text?: Nullable<string>; location?: Location };
  deleteContentRange?: { range?: Range };
  updateTextStyle?: { range?: Range; textStyle?: TextStyle; fields?: Nullable<string> };
  updateParagraphStyle?: {
    range?: Range;
    paragraphStyle?: ParagraphStyle;
    fields?: Nullable<string>;
  };
};

export type BatchUpdateDocumentResponse = {
  documentId?: Nullable<string>;
  replies?: unknown[];
  [field: string]: unknown;
};

export type DocumentsGetParams = {
  documentId: string;
  suggestionsViewMode?: string;
  includeTabsContent?: boolean;
  fields?: string;
};

export const createDocsApi = (client: GoogleOAuthClient) => ({
  documents: {
    get: endpoint<DocumentsGetParams, Document>(
      client,
      method("GET", `${DOCS}/documents/{documentId}`, ["documentId"]),
    ),
    create: endpoint<{ requestBody: Document }, Document>(
      client,
      method("POST", `${DOCS}/documents`),
    ),
    batchUpdate: endpoint<
      { documentId: string; requestBody: { requests: Request[] } },
      BatchUpdateDocumentResponse
    >(
      client,
      method("POST", `${DOCS}/documents/{documentId}:batchUpdate`, ["documentId"]),
    ),
  },
});

export type DocsApi = ReturnType<typeof createDocsApi>;
