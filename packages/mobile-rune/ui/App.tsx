// The phone app's root. `Root` renders the main window; `initialState` seeds the host store.
// STELLA_PHONE_UI=probe renders the minimal first-light probe screen; otherwise the phone shell.
import { Probe } from "./Probe";
import { PhoneRoot } from "./PhoneRoot";

export function initialState() {
  return { error: null, swaps: 0, lastSwapMs: null };
}

const mode = (globalThis as any).__native?.env?.env?.STELLA_PHONE_UI ?? "phone";

export function Root() {
  if (mode === "probe") {
    return (
      <window id="main" bg="#101012">
        <Probe />
      </window>
    );
  }
  return <PhoneRoot />;
}
