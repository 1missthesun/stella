import { sidebarSections } from "@/features/workspace-display/sidebar-sections";
import { EmptyState, Icons } from "../../kit";

/** desktop-ui's `UnavailableFile`: a restored file tab whose file can't be opened any more. */
export function UnavailableFile({ name, message }: { name: string; message: string }) {
  return (
    <EmptyState
      motif="unavailable"
      title="File unavailable"
      detail={name}
      body={message}
      action={{ label: "Browse files", icon: Icons.stella.LayoutList, onClick: () => sidebarSections.openSectionTab("files") }}
    />
  );
}
