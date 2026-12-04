import type { TSchema } from "@sinclair/typebox";
import {
  DRIVE_TOOL_DESCRIPTION,
  DRIVE_TOOL_NAME,
  DRIVE_TOOL_PARAMETERS,
  DRIVE_TOOL_REPLAY,
} from "@stella/runtime/kernel/tools/defs/drive-def.js";
import type { DriveFile } from "@stella/contracts/backend/drive";
import {
  DRIVE_TRASH_ACTIONS,
  runDriveTrashAction,
  type DriveTrashActions,
} from "@stella/runtime/kernel/tools/defs/drive-trash-actions.js";
import type { CloudCodeSourceAgentTool } from "./cloud-code-tool.js";
import { WORLD_ROOT } from "./workspace.js";

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

const failure = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  details: null,
  isError: true,
});

const describe = (file: DriveFile): string =>
  `${file.path} (${file.contentType}, ${file.sizeBytes} bytes, ${file.source})`;

export type CloudDriveToolOptions = Readonly<{
  ownerInternal: (name: string, args: unknown) => Promise<unknown>;
}>;

export const createCloudDriveTool = (
  options: CloudDriveToolOptions,
): CloudCodeSourceAgentTool => ({
  name: DRIVE_TOOL_NAME,
  replay: DRIVE_TOOL_REPLAY,
  label: "Drive",
  workingText: "Working in the drive",
  description: DRIVE_TOOL_DESCRIPTION,
  parameters: DRIVE_TOOL_PARAMETERS as unknown as TSchema,
  execute: async (_toolCallId, params) => {
    const args = (params ?? {}) as Record<string, unknown>;
    const action = typeof args.action === "string" ? args.action.trim() : "";
    const trashAction = DRIVE_TRASH_ACTIONS.find((name) => name === action);
    if (action !== "list" && action !== "fetch" && !trashAction) {
      return failure("drive requires action to be 'list', 'fetch', 'delete', 'deleted' or 'restore'.");
    }
    try {
      if (trashAction) {
        const outcome = await runDriveTrashAction(trashAction, args, {
          moveToTrash: async (paths) =>
            (await options.ownerInternal("drive.moveToTrash", { paths })) as Awaited<ReturnType<DriveTrashActions["moveToTrash"]>>,
          trash: async (limit) =>
            (await options.ownerInternal("drive.trash", { limit })) as Awaited<ReturnType<DriveTrashActions["trash"]>>,
          restore: async (ids) =>
            (await options.ownerInternal("drive.restore", { ids })) as Awaited<ReturnType<DriveTrashActions["restore"]>>,
        });
        return outcome.ok
          ? { content: [{ type: "text" as const, text: outcome.text }], details: outcome.details }
          : failure(outcome.error);
      }
      if (action === "list") {
        const prefix =
          typeof args.prefix === "string" && args.prefix.trim()
            ? args.prefix.trim()
            : undefined;
        const requested = Number(args.limit);
        const limit = Number.isFinite(requested)
          ? Math.min(Math.max(Math.trunc(requested), 1), MAX_LIST_LIMIT)
          : DEFAULT_LIST_LIMIT;
        const { files } = (await options.ownerInternal("drive.list", {
          ...(prefix ? { prefix } : {}),
          limit,
        })) as { files: DriveFile[] };
        if (files.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: prefix
                  ? `No files in the user's drive under ${prefix}.`
                  : "The user's drive is empty.",
              },
            ],
            details: { files: [] },
          };
        }
        return {
          content: [
            {
              type: "text" as const,
              text: [
                `${files.length} file(s) in the user's drive${prefix ? ` under ${prefix}` : ""}:`,
                ...files.map((file) => `- ${describe(file)}`),
                "Use drive fetch with one of these paths to get a path to Read.",
              ].join("\n"),
            },
          ],
          details: { files },
        };
      }

      const drivePath = typeof args.path === "string" ? args.path.trim() : "";
      if (!drivePath) {
        return failure("drive fetch requires the file's drive path.");
      }
      const file = (await options.ownerInternal("drive.fileUrl", {
        path: drivePath,
      })) as { path: string; name: string; sizeBytes: number; contentType: string };
      const worldPath = `${WORLD_ROOT}/drive/${file.path}`;
      return {
        content: [
          {
            type: "text" as const,
            text: `${file.path} is available at ${worldPath} (${file.contentType}, ${file.sizeBytes} bytes). Use Read with that absolute path.`,
          },
        ],
        details: {
          drivePath: file.path,
          path: worldPath,
          contentType: file.contentType,
          sizeBytes: file.sizeBytes,
        },
      };
    } catch (error) {
      return failure(
        `The user's drive refused that request: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  },
});
