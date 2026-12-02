// Android's back button (the app sends `phone.back`; iOS has none). Like a native Android app, it
// closes the topmost thing first: an open menu, dialog or sheet, the file viewer, a focus on one message or agent, the pairing page, then a drawer. With nothing open it goes back to the Chat tab, and from Chat it leaves the app, which
// stays alive in the background (`app.background`), as React Native's back does.

import { dismissTopModal } from "../../../desktop-rune/host/reconciler";
import { fileViewer } from "@/features/workspace-display/file-viewer-store";
import { closeConversationFocus, getConversationFocus } from "@/features/chat/services/conversation-focus-store";
import { onPhoneEvent, phonePost } from "../native/app";
import { phoneNav } from "./nav";
import { connectComputer } from "../computer/ConnectComputer";

function back() {
  if (dismissTopModal()) return;
  if (fileViewer.getSnapshot().fileId) return fileViewer.close();
  if (getConversationFocus()) return closeConversationFocus();
  if (connectComputer.isOpen()) return connectComputer.close();
  const { tab, drawer } = phoneNav.get();
  if (drawer) return phoneNav.backFromDrawer(drawer);
  if (tab !== "chat") return phoneNav.selectTab("chat");
  phonePost({ cmd: "app.background" });
}

let installed = false;

export function installBackButton() {
  if (installed) return;
  installed = true;
  onPhoneEvent("back", back);
}
