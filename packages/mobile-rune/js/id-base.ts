/// <reference path="./natives.d.ts" />
// Evaluated before the host bridge and the UI (boot-dom.ts imports it after the polyfills): where this
// run's element, request and blob numbers start (desktop-rune host/bridge.ts `ID_BASE`). A reload
// in the same engine (`app.reload`, after a switch to another server) starts each run 10⁸ past
// the last, so nothing the engine still holds from the old run is taken for the new run's.
const reloads = Number((__native.env as { reloads?: number }).reloads ?? 0) || 0;
(globalThis as { __runeIdBase?: number }).__runeIdBase = 1 + reloads * 100_000_000;
export {};
