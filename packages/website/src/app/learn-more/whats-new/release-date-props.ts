import { releaseDateLabel, type StellaRelease } from "@stella/contracts/stella-releases";

/**
 * What `ReleaseDate` needs from a release: the day alone as the built page shows it (the same in
 * every zone), and the publish time or release number the browser turns into the reader's local time.
 */
export const releaseDateProps = (entry: StellaRelease) => ({
  label: releaseDateLabel(entry, "en-US", "long", { time: false }),
  date: entry.date,
  ...(entry.from ? {} : { at: entry.at, release: entry.release }),
});
