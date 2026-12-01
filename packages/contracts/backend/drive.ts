import type { PagePreviewShape } from "../page-preview.js";

export type DriveFile = {
  path: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  source: string;
  createdAt: number;
  updatedAt: number;
};

export type DriveFileRecord = {
  path: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  updatedAt: number;
};

export type DriveFinalizeResult = DriveFileRecord & { keptExisting?: true };

export type DriveFileUrl = {
  path: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  url: string;
  expiresAt: number;
  version: string;
};

export type DrivePagePreview = {
  path: string;
  version: string;
  url: string;
  expiresAt: number;
};

export type DriveFileVersions = Record<string, string | null>;

export const DRIVE_VERSIONS_MAX_PATHS = 200;

export type DeviceFileLocation = {
  sourcePath: string;
  deviceId: string;
  deviceName: string;
  drivePath: string | null;
  name: string;
  sizeBytes: number;
  contentType: string;
  updatedAt: number;
};

export type DeviceFileRecordInput = {
  sourcePath: string;
  drivePath?: string;
  sizeBytes: number;
  contentType?: string;
};

export type DriveCalls = {
  "drive.prepareUpload": {
    /**
     * sendWithoutSavingIfFull: a chat image the full Drive can't take is
     * staged for the model instead, under a server-chosen path in
     * UNSAVED_ATTACHMENT_ROOT (result savedToDrive false). Finalize it the same way.
     *
     * ifAbsent: create-only, kept with the upload so its finalize is create-only
     * whatever it sends. An upload prepared while its path is empty is
     * create-only too: a file that appears at the path before it finalizes stays
     * (finalize answers keptExisting). Servers that predate this refuse the
     * argument, so a client that needs it fails closed against them.
     */
    args: { path: string; sizeBytes: number; contentType?: string; sendWithoutSavingIfFull?: boolean; ifAbsent?: boolean };
    result: { path: string; uploadId: string; uploadUrl: string; contentType: string; savedToDrive?: false };
  };
  "drive.finalizeUpload": {
    /**
     * ifAbsent: create-only. When the path already holds another file at the
     * final commit, that file stays, this upload is discarded, and the result
     * is the kept file with keptExisting true. An upload prepared create-only
     * (see drive.prepareUpload) finalizes this way even without it.
     */
    args: { path: string; uploadId: string; contentType?: string; source?: string; ifAbsent?: boolean };
    result: DriveFinalizeResult;
  };
  "drive.fileUrl": {
    args: { path: string };
    result: DriveFileUrl;
  };
  "drive.pagePreview": {
    args: { path: string; shape?: PagePreviewShape };
    result: DrivePagePreview;
  };
  "drive.delete": {
    args: { path: string };
    result: { deleted: boolean };
  };
  "drive.list": {
    args: { prefix?: string; limit?: number };
    result: { files: DriveFile[] };
  };
  "drive.recordDeviceFiles": {
    args: { deviceId: string; deviceName?: string; files: DeviceFileRecordInput[] };
    result: { recorded: number };
  };
  "drive.locateDeviceFiles": {
    args: { paths: string[] };
    result: { files: DeviceFileLocation[] };
  };
};

export type DriveViews = {
  "drive.files": {
    args: { prefix?: string; limit?: number };
    result: DriveFile[];
  };
  "drive.versions": {
    args: { paths: string[] };
    result: DriveFileVersions;
  };
};
