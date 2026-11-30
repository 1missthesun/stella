// The signed-in account's Drive, for views' `<Image src="stella://drive/…">` (files `stella.keepFile`
// kept): ViewsAccountBridge sets it while someone is signed in; shared links have none.
import { driveImageUrls, type ViewDriveClient } from "@stella/views/picked-files";

let client: ViewDriveClient | null = null;

export const setViewDriveClient = (next: ViewDriveClient | null) => {
  client = next;
};

/** Signed URLs for Drive images, reused until shortly before they expire. */
export const viewDriveUrls = driveImageUrls(() => client);
