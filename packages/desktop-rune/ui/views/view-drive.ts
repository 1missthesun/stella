// The Drive (the account's, or this computer's own while no one is signed in), for views' `<Image src="stella://drive/…">` (files `stella.keepFile`
// kept): ViewsAccountBridge sets it while someone is signed in or this computer serves itself; shared links have none.
import { driveImageUrls, type ViewDriveClient } from "@stella/views/picked-files";

let client: ViewDriveClient | null = null;

export const setViewDriveClient = (next: ViewDriveClient | null) => {
  client = next;
};

/** Signed URLs for Drive images, reused until shortly before they expire. */
export const viewDriveUrls = driveImageUrls(() => client);
