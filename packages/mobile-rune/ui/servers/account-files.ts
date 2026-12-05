// What the Files tab lists and shows from this phone itself: generated pictures (and their
// prompts), pages, chat artifacts, saved outputs, Drive thumbnails and chat cards' pictures. They
// are kept on the phone, not in the account, so they go whenever the account does: on leaving a
// server, on sign-out, and when another account signs in.
//
// Work for the account can still be under way when it goes (a media job's file downloading, a
// thumbnail being made). The account's generation moves first (device-files-generation), so that
// work writes, lists and shows nothing once it finishes, and removes what it had already written;
// then what is on the phone goes.
import { forgetMediaOutputs } from "../../js/media-outputs";
import { forgetChatEvidence } from "../../js/chat-evidence";
import { retireDeviceFiles } from "../../../desktop-rune/ui/features/workspace-display/device-files-generation";
import { forgetGeneratedMediaItems } from "../../../desktop-rune/ui/shell/display/payload-to-tab-spec";
import { forgetCanvasHtmlItems } from "../../../desktop-rune/ui/shell/display/canvas-tab/canvas-items";
import { forgetArtifactFileEntries } from "../../../desktop-rune/ui/features/workspace-display/files-index";
import { forgetFileThumbnails } from "../phone/pages/files/thumbnails";

export const forgetAccountFiles = (): void => {
  retireDeviceFiles();
  forgetGeneratedMediaItems();
  forgetCanvasHtmlItems();
  forgetArtifactFileEntries();
  forgetMediaOutputs();
  forgetFileThumbnails();
  forgetChatEvidence();
};
