import type { ComponentType } from "react";
import { isDocumentTab, useActiveSidebarSection, useSidebarActiveTabId, useSidebarOpenTabs } from "@/features/workspace-display/sidebar-sections";
import { FileSidebarTabExistenceReconciler } from "@/shell/sidebar-sections/FileSidebarTabExistenceReconciler";
import { RetainedSurface } from "../../kit";
import { AppsSection } from "./AppsSection";
import { BrowserSection } from "./BrowserSection";
import { UpdatesSection } from "./UpdatesSection";
import { EmailSection } from "./EmailSection";
import { ScheduleSection } from "./ScheduleSection";
import { FilesSection } from "./FilesSection";
import { CloudBrowserTakeoverSection } from "./CloudBrowserTakeoverSection";

type Located = ComponentType<{ location: string | null; active: boolean }>;

const PER_ITEM_BODIES: Record<string, Located> = { files: FilesSection, takeover: CloudBrowserTakeoverSection };

/** Each sidebar section stays mounted on the stage, shown when its tab is. */
export function SidebarSectionBody() {
  const tabs = useSidebarOpenTabs();
  const activeTabId = useSidebarActiveTabId();
  const activeSection = useActiveSidebarSection();
  return (
    <>
      <FileSidebarTabExistenceReconciler />
      {tabs.map((tab) => {
        const Body = PER_ITEM_BODIES[tab.kind];
        if (!Body || isDocumentTab(tab)) return null;
        const active = tab.id === activeTabId;
        return (
          <RetainedSurface key={tab.id} id={`sidebar-section-${tab.id}`} active={active} layered>
            <Body location={tab.location} active={active} />
          </RetainedSurface>
        );
      })}
      <RetainedSurface id="sidebar-section-apps" active={activeSection === "apps"} layered>
        <AppsSection />
      </RetainedSurface>
      <RetainedSurface id="sidebar-section-browser" active={activeSection === "browser"} layered>
        <BrowserSection />
      </RetainedSurface>
      <RetainedSurface id="sidebar-section-updates" active={activeSection === "updates"} layered>
        <UpdatesSection />
      </RetainedSurface>
      <RetainedSurface id="sidebar-section-email" active={activeSection === "email"} layered>
        <EmailSection active={activeSection === "email"} />
      </RetainedSurface>
      <RetainedSurface id="sidebar-section-schedule" active={activeSection === "schedule"} layered>
        <ScheduleSection active={activeSection === "schedule"} />
      </RetainedSurface>
    </>
  );
}
