// A stand-in copy (contracts/stand-in.ts): main's own AI calls (voice sessions, anything else) that reach for the
// network fail loudly, as the runtime worker's do. Before anything main-process.js imports can start a request.
import { installStandInGuard } from "@stella/node-shared/shared/stand-in-guard.js";

installStandInGuard();
