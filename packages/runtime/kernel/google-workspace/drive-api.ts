import {
  callGoogleApi,
  googleApiEndpoint as endpoint,
  googleApiMethod as method,
  type GoogleOAuthClient,
  type Nullable,
} from "./google-rest.js";

const DRIVE = "https://www.googleapis.com/drive/v3";

export type File = {
  id?: Nullable<string>;
  name?: Nullable<string>;
  mimeType?: Nullable<string>;
  modifiedTime?: Nullable<string>;
  viewedByMeTime?: Nullable<string>;
  parents?: string[];
  trashed?: Nullable<boolean>;
  [field: string]: unknown;
};

export type FileList = { files?: File[]; nextPageToken?: Nullable<string> };

export type User = {
  displayName?: Nullable<string>;
  emailAddress?: Nullable<string>;
};

export type Reply = {
  id?: Nullable<string>;
  content?: Nullable<string>;
  author?: User;
  createdTime?: Nullable<string>;
  action?: Nullable<string>;
};

export type Comment = {
  id?: Nullable<string>;
  content?: Nullable<string>;
  author?: User;
  createdTime?: Nullable<string>;
  resolved?: Nullable<boolean>;
  quotedFileContent?: { value?: Nullable<string>; mimeType?: Nullable<string> };
  replies?: Reply[];
};

export type CommentList = {
  comments?: Comment[];
  nextPageToken?: Nullable<string>;
};

export type FilesListParams = {
  q?: string;
  fields?: string;
  spaces?: string;
  pageSize?: number;
  pageToken?: string;
  corpus?: "user" | "domain";
  supportsAllDrives?: boolean;
  includeItemsFromAllDrives?: boolean;
};

export type FilesGetParams = {
  fileId: string;
  fields?: string;
  supportsAllDrives?: boolean;
};

export type FilesDownloadParams = {
  fileId: string;
  alt: "media";
  supportsAllDrives?: boolean;
};

export type FilesCreateParams = {
  requestBody: File;
  fields?: string;
  supportsAllDrives?: boolean;
};

export type FilesUpdateParams = {
  fileId: string;
  requestBody?: File;
  addParents?: string;
  removeParents?: string;
  fields?: string;
  supportsAllDrives?: boolean;
};

const filesGet = method("GET", `${DRIVE}/files/{fileId}`, ["fileId"]);

export const createDriveApi = (client: GoogleOAuthClient) => ({
  files: {
    list: endpoint<FilesListParams, FileList>(client, method("GET", `${DRIVE}/files`)),
    create: endpoint<FilesCreateParams, File>(client, method("POST", `${DRIVE}/files`)),
    get: endpoint<FilesGetParams, File>(client, filesGet),
    download: (params: FilesDownloadParams) =>
      callGoogleApi<ArrayBuffer>(client, filesGet, params, {
        responseType: "arraybuffer",
      }),
    update: endpoint<FilesUpdateParams, File>(
      client,
      method("PATCH", `${DRIVE}/files/{fileId}`, ["fileId"]),
    ),
  },
  comments: {
    list: endpoint<{ fileId: string; fields?: string }, CommentList>(
      client,
      method("GET", `${DRIVE}/files/{fileId}/comments`, ["fileId"]),
    ),
  },
});

export type DriveApi = ReturnType<typeof createDriveApi>;
