// Which signed-in account the files this device keeps for it belong to, as a number that moves on
// whenever they are forgotten (the phone's Files tab lists: saved outputs, generated pictures,
// pages, artifacts, thumbnails and chat cards; packages/mobile-rune ui/servers/account-files.ts).
// Work started for one account can finish after it has gone (a sign-out, another account signing
// in, another server): a download, a thumbnail, a media job's save. Such work takes the generation
// when it starts and checks it again before it writes, lists or shows anything; a mismatch means
// what it made is the previous account's, and it is dropped (and removed from disk) instead.
// A computer never forgets its account's files this way, so its generation stays 0.

let generation = 0;

export const deviceFilesGeneration = (): number => generation;

/** Whether work started at `started` still belongs to the signed-in account's files. */
export const deviceFilesCurrent = (started: number): boolean => started === generation;

/** The account's files are about to be forgotten: everything started before this is stale from now on. */
export const retireDeviceFiles = (): void => {
  generation += 1;
};