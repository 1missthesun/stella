// A cloud task's `view` tool hands each version of a view to its turn broker, which puts it into
// the user's chat as a view card (`@stella/contracts/view-card`), and new data alone for a view
// that exists (`dataOnly`), which the broker puts into the account's view index as the view's live
// data (`viewIndex.setData`) for every device showing it.
export const CLOUD_VIEW_PATH = "/api/cloud/view";

export type CloudViewRequest = {
  turnId: string;
  filePath: string;
  slug: string;
  title: string;
  source: string;
  data?: unknown;
  createdAt: number;
  /** Where the task made it to be listed: Apps or Views (`ViewIndexRecordArgs.kind`). */
  kind?: "view" | "app";
};

/** New data for a view the chat already has; its code and saved state stay. */
export type CloudViewDataRequest = {
  turnId: string;
  dataOnly: true;
  slug: string;
  data: unknown;
  createdAt: number;
};

export type CloudViewResponse = { ok: true; posted: boolean } | { ok: false; error: string };

export type CloudViewDataResponse = { ok: true; updated: boolean; title: string; filePath: string; dataAt: number } | { ok: false; error: string };
