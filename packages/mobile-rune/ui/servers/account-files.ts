// What the Files tab lists and shows from this phone itself: generated pictures (and their
// prompts), pages, chat artifacts, saved outputs and Drive thumbnails. They are kept on the phone,
// not in the account, so they go whenever the account does: on leaving a server, on sign-out, and
// when another account signs in.
import { forgetMediaOutputs } from "../../js/media-outputs";
import { forgetGeneratedMediaItems } from "../../../desktop-rune/ui/shell/display/payload-to-tab-spec";
import { forgetCanvasHtmlItems } from "../../../desktop-rune/ui/shell/display/canvas-tab/canvas-items";
import { forgetArtifactFileEntries } from "../../../desktop-rune/ui/features/workspace-display/files-index";
import { forgetFileThumbnails } from "../phone/pages/files/thumbnails";

export const forgetAccountFiles = (): void => {
  forgetGeneratedMediaItems();
  forgetCanvasHtmlItems();
  forgetArtifactFileEntries();
  forgetMediaOutputs();
  forgetFileThumbnails();
};
