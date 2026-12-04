import { existsSync } from "node:fs";
import { chown, constants as fsConstants, mkdir, open } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertCloudMountedDirectoryBoundary,
  assertToolOwnedDirectory,
  CLOUD_TOOL_PROCESS_IDENTITY,
  proveStrictCloudProcessIsolation,
} from "./cloud-process-isolation.js";
import {
  emptyDriveSync,
  materializeDriveFiles,
  type DriveSyncResult,
} from "./drive-sync.js";
import { snapshotDriveTree, type DriveTreeSnapshot } from "./drive-writeback.js";
import {
  attachDriveView,
  DRIVE_VIEW_FILES,
  driveViewMounted,
  type DriveViewLink,
} from "./drive-view.js";
import { driveHydrationNotice, driveViewNotice } from "./general-agent-prompt.js";
import { markTurnStep } from "./turn-timing.js";
import { worldDriveWorkspace } from "./workspace-paths.js";

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

export const prepareCloudToolFilesystem = async (args: {
  workspaceRoot: string;
  workspaceStateDir?: string;
  driveStateDir?: string;
  toolHome: string;
}): Promise<void> => {
  await assertCloudMountedDirectoryBoundary({
    workspaceRoot: args.workspaceRoot,
  });
  const ensureToolDirectory = async (target: string): Promise<void> => {
    let created = false;
    try {
      await mkdir(target, { mode: 0o700 });
      created = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const handle = await open(
      target,
      fsConstants.O_RDONLY |
        (fsConstants.O_DIRECTORY ?? 0) |
        (fsConstants.O_NOFOLLOW ?? 0),
    );
    try {
      const details = await handle.stat();
      if (!details.isDirectory()) {
        throw new Error("Cloud tool state must be a real directory.");
      }
      if (created) {
        await handle.chown(
          CLOUD_TOOL_PROCESS_IDENTITY.uid,
          CLOUD_TOOL_PROCESS_IDENTITY.gid,
        );
        await handle.chmod(0o700);
      } else if (
        details.uid === CLOUD_TOOL_PROCESS_IDENTITY.uid &&
        details.gid === CLOUD_TOOL_PROCESS_IDENTITY.gid
      ) {
        await handle.chmod(0o700);
      }
    } finally {
      await handle.close();
    }
    await assertToolOwnedDirectory(target, 0o700);
  };
  if (args.driveStateDir) {
    const driveRoot = path.dirname(args.driveStateDir);
    try {
      await mkdir(driveRoot, { mode: 0o750 });
      await chown(
        driveRoot,
        CLOUD_TOOL_PROCESS_IDENTITY.uid,
        CLOUD_TOOL_PROCESS_IDENTITY.gid,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  await ensureToolDirectory(args.toolHome);
  for (const target of new Set(
    [args.workspaceStateDir, args.driveStateDir].filter(
      (candidate): candidate is string =>
        typeof candidate === "string" && candidate !== args.toolHome,
    ),
  )) {
    await ensureToolDirectory(target);
  }
  await proveStrictCloudProcessIsolation();
};

export const resolveOfficeBinPath = (): string | undefined => {
  const candidate =
    process.env.STELLA_OFFICE_BIN?.trim() ||
    fileURLToPath(
      new URL("../../stella-office/bin/stella-office.js", import.meta.url),
    );
  return existsSync(candidate) ? candidate : undefined;
};

export const hydrateDriveForAgentTurn = async (
  options: Parameters<typeof materializeDriveFiles>[0],
  materialize: typeof materializeDriveFiles = materializeDriveFiles,
): Promise<DriveSyncResult> => {
  try {
    return await materialize(options);
  } catch (error) {
    throw new Error(
      `Drive hydration could not establish an authoritative workspace; refusing to run the agent against stale or incomplete files: ${asError(error).message}`,
      { cause: error },
    );
  }
};

export type TurnDrive = {
  driveSync: DriveSyncResult;
  driveBefore: DriveTreeSnapshot;
  /** The turn's note on the drive folder ("" when there is nothing to say). */
  notice: string;
  /** Where the files a save reads live: the whole-Drive view's store, or the drive folder itself. */
  saveRoot: string;
  stateDir: string;
  view?: { link: DriveViewLink; root: string };
};

/**
 * Readies the user's drive for a task's turn. With the whole-Drive view mounted (drive-view.ts) the turn only attaches
 * to it, downloading nothing; otherwise (an image without the view, or a mount that failed) the most recent files are
 * loaded into the drive folder and the turn is told that is only part of the drive.
 */
export const prepareTurnDrive = async (options: {
  turnId: string;
  prompt: string;
  workspaceRoot: string;
  workspaceStateDir: string;
  toolHome: string;
  workspaceRestored: boolean;
  driveEmpty?: boolean;
  owner: { uid: number; gid: number };
  post: (route: string, body: unknown) => Promise<Response>;
  onProgress?: (message: string) => void;
}): Promise<TurnDrive> => {
  const workspace = worldDriveWorkspace(options.workspaceRoot);
  if (await driveViewMounted()) {
    await prepareCloudToolFilesystem({
      workspaceRoot: options.workspaceRoot,
      workspaceStateDir: options.workspaceStateDir,
      toolHome: options.toolHome,
    });
    markTurnStep("toolFilesystemPrepared");
    const link = await attachDriveView(options.post, options.turnId);
    if (!link) {
      throw new Error("The user's drive could not be opened in this workspace; refusing to run the agent without it.");
    }
    try {
      const [journal, pending] = await Promise.all([
        link.journal(),
        snapshotDriveTree(DRIVE_VIEW_FILES).catch(() => new Map()),
      ]);
      markTurnStep("driveHydrated");
      return {
        driveSync: emptyDriveSync(),
        driveBefore: new Map(),
        notice: driveViewNotice([...pending.keys()], Object.keys(journal.deletions).length, options.workspaceRoot),
        saveRoot: DRIVE_VIEW_FILES,
        stateDir: workspace.stateDir,
        view: { link, root: workspace.root },
      };
    } catch (error) {
      link.close();
      throw error;
    }
  }
  await prepareCloudToolFilesystem({
    workspaceRoot: options.workspaceRoot,
    workspaceStateDir: options.workspaceStateDir,
    driveStateDir: workspace.stateDir,
    toolHome: options.toolHome,
  });
  markTurnStep("toolFilesystemPrepared");
  const driveSync = await hydrateDriveForAgentTurn({
    turnId: options.turnId,
    prompt: options.prompt,
    workspaceRoot: workspace.root,
    workspaceRestored: options.workspaceRestored,
    ...(options.driveEmpty === true ? { driveEmpty: true } : {}),
    stateDir: workspace.stateDir,
    owner: options.owner,
    post: options.post,
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  });
  markTurnStep("driveHydrated");
  const driveBefore = await snapshotDriveTree(workspace.root).catch(() => new Map());
  return {
    driveSync,
    driveBefore,
    notice: driveHydrationNotice(driveSync, options.workspaceRoot),
    saveRoot: workspace.root,
    stateDir: workspace.stateDir,
  };
};
