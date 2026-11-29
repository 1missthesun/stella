// Debounced memory reclamation for the Rune Bun host: a full GC + mimalloc shrink once boot
// settles and after heavy bursts (image previews, View stops), at most once per MIN_INTERVAL_MS: a
// burst inside that window moves the shrink to its end rather than dropping it.

const DEFAULT_DELAY_MS = 5_000;
const MIN_INTERVAL_MS = 20_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let lastShrinkAt = 0;

export function scheduleHostShrink(delayMs = DEFAULT_DELAY_MS, force = false): void {
  const wait = force || lastShrinkAt === 0 ? delayMs : Math.max(delayMs, lastShrinkAt + MIN_INTERVAL_MS - Date.now());
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    lastShrinkAt = Date.now();
    Bun.gc(true);
    Bun.shrink();
  }, wait);
  timer.unref();
}
