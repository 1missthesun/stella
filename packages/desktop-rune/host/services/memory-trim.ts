// Debounced memory reclamation for the Rune Bun host: runs full GC + mimalloc shrink once after
// boot settles and after heavy bursts (image previews, View stops, viewer closes), throttled so
// it never interrupts active interactions.

const DEFAULT_DELAY_MS = 5_000;
const MIN_INTERVAL_MS = 20_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let lastShrinkAt = 0;

export function scheduleHostShrink(delayMs = DEFAULT_DELAY_MS, force = false): void {
  if (!force && lastShrinkAt > 0 && Date.now() - lastShrinkAt < MIN_INTERVAL_MS) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    lastShrinkAt = Date.now();
    Bun.gc(true);
    Bun.shrink();
  }, delayMs);
  timer.unref();
}
