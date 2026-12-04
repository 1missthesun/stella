export const DRIVE_TOOL_NAME = "drive";

export const DRIVE_TOOL_DESCRIPTION =
  "Read and tidy the user's Stella Drive — the files they uploaded from any device and the files agents saved there. `list` finds files by drive path; `fetch` puts one on this machine and returns an absolute path to Read. Attachments on the current turn are already provided to you, so use this for a file nobody handed you: something attached earlier in the conversation, or saved by previous work. `delete` moves files or folders (a folder with everything in it) to Recently deleted, where the user can restore them for 30 days; links shared to them stop working at once. Delete only what the user asked to remove, and before deleting say exactly what will go (the paths, and how many files a folder holds) unless they named it themselves. `deleted` lists Recently deleted; `restore` puts an entry back by its id. It cannot write or move files.";

export const DRIVE_TOOL_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["list", "fetch", "delete", "deleted", "restore"],
      description:
        "`list` to find files, `fetch` to bring one here and get a path to Read, `delete` to move files or folders to Recently deleted, `deleted` to list Recently deleted, `restore` to put an entry back.",
    },
    path: {
      type: "string",
      description:
        "fetch: the file's drive path, relative to the drive root and never absolute (`uploads/2026-08-29/photo.jpg`). delete: a file's or folder's drive path (a folder deletes everything under it; end it with `/` to mean only the folder when a file has the same name).",
    },
    paths: {
      type: "array",
      items: { type: "string" },
      description: "delete: several drive paths at once (up to 50).",
    },
    id: {
      type: "string",
      description: "restore: the Recently deleted entry's id, from delete or deleted.",
    },
    prefix: {
      type: "string",
      description:
        "list: restrict to a drive folder (`uploads/`). Omit to list newest first across the whole drive.",
    },
    limit: { type: "number", description: "list and deleted: how many rows, default 50." },
  },
  required: ["action"],
};

// Deletes and restores change the Drive: a retried call after a lost reply could take a file put back or made since.
export const DRIVE_TOOL_REPLAY = "unsafe" as const;
