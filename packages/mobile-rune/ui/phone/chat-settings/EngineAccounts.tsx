import type { EngineProvider } from "@stella/contracts/backend/engines";
import { EngineAccountPanel } from "../account/AiPlansPage";

// packages/mobile's EngineAccountSection (embedded="panel"): the brain page's Claude or ChatGPT
// accounts, the same rows as the Account drawer's AI plans page.

export function EngineAccountSection({ provider }: { provider: EngineProvider; inUse: boolean }) {
  return <EngineAccountPanel provider={provider} />;
}
