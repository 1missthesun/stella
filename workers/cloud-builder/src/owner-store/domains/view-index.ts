// The account's view index (`@stella/owner-store/domains/view-index`, shared with a computer's own
// store): in the cloud, a shared view's link follows each new version and each new data.
import { createViewIndex } from "@stella/owner-store/domains/view-index";
import type { OwnerContext, OwnerDomain } from "../registry.js";
import { refreshViewShare } from "./shares.js";

export {
  assertOwnViewPath,
  boundedViewTime,
  deleteConversationViewIndex,
  readIndexedView,
  setViewKind,
  VIEW_INDEX_DATA_AT_MIGRATION,
  VIEW_INDEX_KIND_MIGRATION,
  VIEW_INDEX_MIGRATION,
  type RecordedVersion,
} from "@stella/owner-store/domains/view-index";

const viewIndex = createViewIndex<OwnerContext>({ changed: refreshViewShare });

export const recordViewVersion = viewIndex.recordViewVersion;
export const setViewData = viewIndex.setViewData;
export const viewIndexDomain = viewIndex.domain satisfies OwnerDomain;
