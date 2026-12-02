/**
 * Which Drive files are the user's, and which are Stella's own.
 *
 * A path with any segment that starts with "." is hidden: Stella keeps its
 * own sync, device and cache state under dot folders (`.stella/…`, evidence
 * `.thumbnails/…`), and a dot folder an agent leaves behind (`.git/…`) is no
 * more the user's file than those. Hidden files stay readable at their exact
 * path, and a listing that names a hidden prefix (Stella's own sync reading
 * `.stella/<feature>/`) still sees everything under it; every other listing
 * (Files, Search, the agents' drive tool) leaves them out.
 *
 * New internal Drive state goes under `.stella/<feature>/` so it stays out of
 * the user's files without another rule here.
 */

export const STELLA_INTERNAL_DRIVE_ROOT = ".stella";

const segmentsOf = (drivePath: string): string[] =>
  drivePath
    .trim()
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");

/** True for a Drive path (or listing prefix) inside a hidden dot folder, or a dotfile itself. */
export const isHiddenDrivePath = (drivePath: string): boolean =>
  segmentsOf(drivePath).some((segment) => segment.startsWith("."));

/** True when a listing under `prefix` should leave hidden files out. */
export const listingHidesInternalFiles = (prefix: string | undefined): boolean =>
  !prefix || !isHiddenDrivePath(prefix);

/** The user's own files from a Drive listing: hidden ones are dropped unless the listing asked for them. */
export const userFacingDriveFiles = <T extends { path: string }>(
  files: readonly T[],
  prefix?: string,
): T[] =>
  listingHidesInternalFiles(prefix)
    ? files.filter((file) => !isHiddenDrivePath(file.path))
    : files.slice();

/**
 * SQL for "this row is not hidden", over a `path` column holding normalized
 * Drive paths (no leading "/" or "./"). `_` and `%` aren't escaped because the
 * patterns only use the literal "." and "/".
 */
export const NOT_HIDDEN_DRIVE_PATH_SQL = "(path NOT LIKE '.%' AND path NOT LIKE '%/.%')";
