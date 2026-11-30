// Whose Drive the open chat's files are in. A paired computer's chat, while open, makes its Drive
// links, file chips and media resolve on that computer (over the device link) instead of the
// account's cloud Drive; everywhere else they stay the account's.

import type { DriveFileUrl } from "@stella/contracts/backend/drive";

export type ComputerDrive = {
  /** The computer's chat, as this phone names it. */
  conversationId: string;
  resolve(path: string): Promise<DriveFileUrl>;
};

let open: ComputerDrive | null = null;
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

/** Opens a computer's Drive for its chat; the returned function closes it again. */
export const openComputerDrive = (drive: ComputerDrive): (() => void) => {
  open = drive;
  notify();
  return () => {
    if (open !== drive) return;
    open = null;
    notify();
  };
};

export const computerDrive = (): ComputerDrive | null => open;

export const subscribeComputerDrive = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
