// The phone's screen for a self-hosted server it has no session on: packages/mobile's
// app/connect-server with `reason: "signed-out"`, in place of the desktop's pairing dialog.
import { SignedOutOfServer } from "../../../../../../ui/servers/ConnectServer";

export function SelfHostPairScreen() {
  return <SignedOutOfServer />;
}
