import { useState } from "react";
import { House, LayoutGrid, ListTodo, Plus, Wallet } from "lucide-react";
import MobileCaptureSheet from "@/components/MobileCaptureSheet";
import { useWorkspaceLayout } from "@/hooks/useWorkspaceLayout";
import { useNavigationStore } from "@/stores/navigationStore";

/** Phone bottom bar: two sections, a central Add button (voice, photo, file, typing), one section and the full menu. */
export default function MobileBottomNav() {
  const { activeSection, setActiveSection, sidebarOpen, setSidebarOpen } = useNavigationStore();
  const { visible } = useWorkspaceLayout();
  const [captureOpen, setCaptureOpen] = useState(false);
  const isVisible = (id: string) => visible.some((section) => section.id === id);
  const tab = (id: string, label: string, Icon: typeof House) =>
    isVisible(id) ? (
      <button
        type="button"
        key={id}
        className="mc-mobile-tab"
        aria-current={activeSection === id && !sidebarOpen ? "page" : undefined}
        onClick={() => {
          setSidebarOpen(false);
          setActiveSection(id);
        }}
      >
        <Icon size={22} strokeWidth={1.9} />
        <span>{label}</span>
      </button>
    ) : (
      <span key={id} aria-hidden="true" />
    );
  const onKnownTab = ["dashboard", "tasks", "payments"].includes(activeSection);
  return (
    <>
      <nav className="mc-mobile-nav mc-mobile-nav-v2 lg:hidden" aria-label="Mobile navigation">
        {tab("dashboard", "Today", House)}
        {tab("tasks", "Tasks", ListTodo)}
        <button
          type="button"
          className="mc-mobile-add"
          aria-label="Add: speak, type, photo or file"
          aria-haspopup="dialog"
          aria-expanded={captureOpen}
          onClick={() => setCaptureOpen(true)}
        >
          <span className="mc-mobile-add-disc"><Plus size={26} strokeWidth={2.4} /></span>
          <span>Add</span>
        </button>
        {tab("payments", "Finance", Wallet)}
        <button
          type="button"
          className="mc-mobile-tab"
          data-workspace-trigger
          aria-label="Open all sections"
          aria-haspopup="dialog"
          aria-expanded={sidebarOpen}
          aria-current={!onKnownTab && !sidebarOpen ? "page" : undefined}
          onClick={() => setSidebarOpen(true)}
        >
          <LayoutGrid size={22} strokeWidth={1.9} />
          <span>Menu</span>
        </button>
      </nav>
      <MobileCaptureSheet open={captureOpen} onOpenChange={setCaptureOpen} />
    </>
  );
}
