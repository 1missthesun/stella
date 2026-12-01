/**
 * How many of `records` were already in `seen`, when `records` is `seen` with more records after it
 * (the same objects, in the same places); null when anything before them changed.
 */
export const appendedFrom = <T>(records: readonly T[], seen: readonly T[]): number | null => {
  if (records.length < seen.length) return null;
  for (let index = 0; index < seen.length; index += 1) {
    if (records[index] !== seen[index]) return null;
  }
  return seen.length;
};
