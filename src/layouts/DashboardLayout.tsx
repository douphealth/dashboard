import CrossDeviceSyncBar from "@/components/CrossDeviceSyncBar";
import PrintToolbar, { PrintDocumentFooter } from "@/components/PrintToolbar";
import Sidebar from "@/components/Sidebar";
import TopBar from "@/components/TopBar";
import StatusBar from "@/components/StatusBar";
import MobileBottomNav from "@/components/MobileBottomNav";
import DailyBriefingBanner from "@/components/DailyBriefingBanner";
import WorkspaceDirectory from "@/components/WorkspaceDirectory";
import WorkspaceSectionNav from "@/components/WorkspaceSectionNav";
import WorkspaceNavigationEffects from "@/components/WorkspaceNavigationEffects";
import NavigationAccountSync from "@/components/NavigationAccountSync";
import DeletedResourcesAccountSync from "@/components/DeletedResourcesAccountSync";
import { BackgroundIntelligence } from "@/hooks/useBackgroundIntelligence";

import { DashboardProvider, useDashboardOptional } from "@/contexts/DashboardContext";
import { useNavigationStore } from "@/stores/navigationStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { sectionFromHash } from "@/lib/workspaceCatalog";

import React, { Suspense, useEffect } from "react";
import { useA11yStore } from "@/stores/a11yStore";
import { lazyWithRetry as lazy } from "@/lib/lazyWithRetry";
import RouteErrorBoundary from "@/components/RouteErrorBoundary";
import SnapCapture from "@/components/SnapCapture";

const VoiceCapture = lazy(() => import("@/components/VoiceCapture"));
// Only the credentials and family-vault sections need the vault gate and its backup
// controls, and the device-status recorder renders nothing, so none of them is part of the
// app shell every open must download first.
const importPrivateVaultGate = () => import("@/components/PrivateVaultGate");
const PrivateVaultGate = lazy(importPrivateVaultGate);
const VaultBackupControls = lazy(() => import("@/components/VaultBackupControls"));
const DeviceStatusRecorder = lazy(() =>
  import("@/components/DataSafetyPanels").then((module) => ({
    default: module.DeviceStatusRecorder,
  })),
);
const PRIVATE_SECTIONS = new Set(["credentials", "family-vault"]);

type SectionModule = { default: React.ComponentType<any> };

// One importer per section: the lazy components use them, and the active section's chunk
// is requested at module load (below) so it downloads while local storage opens instead
// of after the loading splash.
const sectionImporters: Record<string, () => Promise<SectionModule>> = {
  dashboard: () => import("@/pages/DashboardHome"),
  now: () => import("@/pages/NowTodayPage"),
  decisions: () => import("@/pages/DecisionsPage"),
  tasks: () => import("@/pages/TasksPage"),
  "google-tasks": () => import("@/pages/GoogleTasksPage"),
  "control-room": () => import("@/pages/GrowthControlRoomPage"),
  websites: () => import("@/pages/WebsitesPage"),
  "wp-manage": () => import("@/pages/WordPressManagementPage"),
  github: () => import("@/pages/GitHubPage"),
  builds: () => import("@/pages/BuildsPage"),
  "apps-funnels": () => import("@/pages/AppsFunnelsPage"),
  links: () => import("@/pages/LinksPage"),
  "ai-prompts": () => import("@/pages/AIPromptsPage"),
  notes: () => import("@/pages/NotesPage"),
  focus: () => import("@/pages/FocusPage"),
  calendar: () => import("@/pages/CalendarPage"),
  "family-schedule": () => import("@/pages/FamilySchedulePage"),
  projects: () => import("@/pages/ProjectsPage"),
  settings: () => import("@/pages/SettingsPage"),
  payments: () => import("@/pages/PaymentsPage"),
  ideas: () => import("@/pages/IdeasPage"),
  credentials: () => import("@/pages/CredentialsPage"),
  "family-vault": () => import("@/pages/FamilyVaultPage"),
  seo: () => import("@/pages/SEOPage"),
  cloudflare: () => import("@/pages/CloudflarePage"),
  vercel: () => import("@/pages/VercelPage"),
  habits: () => import("@/pages/HabitsPage"),
  review: () => import("@/pages/ReviewPage"),
  "control-center": () => import("@/pages/ControlCenterPage"),
  industry: () => import("@/pages/IndustryPage"),
  mentions: () => import("@/pages/MentionsPage"),
  audience: () => import("@/pages/AudiencePage"),
  reminders: () => import("@/pages/RemindersPage"),
  demo: () => import("@/pages/DemoPage"),
};
const importCustomModulePage = () => import("@/pages/CustomModulePage");
const CustomModulePage = lazy(importCustomModulePage);

const sectionMap: Record<string, React.LazyExoticComponent<React.ComponentType<any>>> =
  Object.fromEntries(Object.entries(sectionImporters).map(([id, load]) => [id, lazy(load)]));
const DashboardHome = sectionMap.dashboard;

// A bookmarked #section=… link selects its section before the first render
// (client only). Otherwise the persisted section, usually Today, is downloaded
// and started first and WorkspaceNavigationEffects switches away afterwards.
// The same validation (catalog id or custom module) as readLocation applies.
if (typeof window !== "undefined") {
  const fromHash = sectionFromHash(window.location.hash);
  if (fromHash && fromHash !== useNavigationStore.getState().activeSection) {
    useNavigationStore.getState().setActiveSection(fromHash);
  }
  // Start the first section's download now. A morning-email link (?section=…) wins,
  // exactly as the effect in DashboardLayout applies it after mount.
  let requested: string | null = null;
  try {
    requested = new URL(window.location.href).searchParams.get("section");
  } catch {
    requested = null;
  }
  const initial =
    requested && requested in sectionImporters ? requested : useNavigationStore.getState().activeSection;
  const importer = initial.startsWith("custom-")
    ? importCustomModulePage
    : (sectionImporters[initial] ?? sectionImporters.dashboard);
  void importer().catch(() => undefined);
  if (PRIVATE_SECTIONS.has(initial)) void importPrivateVaultGate().catch(() => undefined);
}

function LoadingSkeleton() {
  return (
    <div className="animate-pulse space-y-4 p-2">
      <div className="h-8 rounded-xl bg-muted/50 w-48" />
      <div className="v10-skeleton h-24" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
        {[...Array(4)].map((_, i) => (
          <div key={i} className="v10-skeleton h-32" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="v10-skeleton h-64" />
        <div className="v10-skeleton h-64" />
      </div>
    </div>
  );
}

export default function DashboardLayout() {
  const dashboard = useDashboardOptional();
  const applyA11y = useA11yStore((s) => s.apply);
  // Hooks must run before any early return so their order is identical on
  // every render (react-hooks/rules-of-hooks).
  const { activeSection, density } = useNavigationStore();
  const floatingCaptureDockVisible = useSettingsStore((state) => state.floatingCaptureDockVisible);
  useEffect(() => {
    applyA11y();
  }, [applyA11y]);
  // Links from the morning email open a section directly (?section=tasks).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const requested = url.searchParams.get("section");
    if (!requested) return;
    if (requested in sectionMap) useNavigationStore.getState().setActiveSection(requested);
    url.searchParams.delete("section");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  if (!dashboard) {
    return (
      <DashboardProvider>
        <DashboardLayout />
      </DashboardProvider>
    );
  }

  const { isLoading, loadingSlow, bootError } = dashboard;
  const Section = activeSection.startsWith("custom-")
    ? CustomModulePage
    : sectionMap[activeSection] || DashboardHome;

  if (isLoading || bootError) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background p-5">
        <section
          className="w-full max-w-sm space-y-4 rounded-3xl border border-border bg-card p-6 text-center shadow-lg"
          role={bootError ? "alert" : "status"}
        >
          <img src="/mission-control-mark.svg" alt="" className="mx-auto h-16 w-16 rounded-2xl" />
          <h1 className="text-lg font-bold">
            {bootError ? "Device storage needs attention" : "Opening Mission Control"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {bootError
              ? "Your saved data has not been cleared. The browser could not finish opening local storage."
              : loadingSlow
                ? "This is taking longer than expected. Another open tab or device storage may be holding a database operation."
                : "Reading your saved work on this device..."}
          </p>
          {bootError && (
            <p
              className="break-words rounded-xl bg-secondary p-3 text-left text-xs"
              data-testid="bootstrap-error"
            >
              {bootError}
            </p>
          )}
          {(loadingSlow || bootError) && (
            <>
              <p className="text-xs text-muted-foreground">
                Do not clear website data or uninstall the app. Close other Mission Control tabs,
                then retry.
              </p>
              <button
                type="button"
                className="min-h-11 w-full rounded-xl bg-primary px-4 font-semibold text-primary-foreground"
                onClick={() => window.location.reload()}
              >
                Try loading again
              </button>
            </>
          )}
        </section>
      </main>
    );
  }

  return (
    <div
      className="enterprise-shell mc13-shell mc-workspace-shell relative flex h-dvh min-h-0 overflow-hidden bg-background"
      data-density={density}
    >
      <WorkspaceNavigationEffects />
      <NavigationAccountSync />
      <DeletedResourcesAccountSync />
      <Suspense fallback={null}>
        <DeviceStatusRecorder />
      </Suspense>
      <BackgroundIntelligence />
      <div className="v10-aurora-bg" aria-hidden />
      <a href="#main-content" className="a11y-skip-link">
        Skip to content
      </a>
      {/* Hide sidebar on mobile — use bottom nav instead */}
      <div className="mc13-sidebar-wrap relative z-[1] hidden lg:block">
        <Sidebar />
      </div>
      <div
        id="workspace-scroll"
        className="mc13-main-wrap relative flex min-w-0 flex-1 flex-col overflow-y-auto"
      >
        <TopBar />
        <CrossDeviceSyncBar />
        <main
          id="main-content"
          tabIndex={-1}
          className="mc13-main mobile-content-pad flex-1 lg:pb-0"
        >
          <div
            className="mc13-page max-w-[1680px] mx-auto px-3 pb-5 pt-3 sm:p-5 lg:p-7 xl:p-9"
            data-print-section={activeSection}
          >
            <div className="mc-workspace-toolbar">
              <WorkspaceSectionNav />
              <PrintToolbar section={activeSection} />
            </div>
            {(activeSection === "tasks" || activeSection === "focus") && <DailyBriefingBanner />}

            {activeSection === "credentials" && (
              <p className="mc-print-only mc-print-credential-notice">
                Credential inventory is restricted in printed reports for security. Passwords, API
                keys, tokens and account secrets are intentionally excluded. Open the encrypted
                vault on an authorized device to manage records.
              </p>
            )}
            <div className="mc-print-section-content">
              <RouteErrorBoundary sectionName={activeSection} key={activeSection}>
                <Suspense fallback={<LoadingSkeleton />}>
                  <div
                    key={activeSection}
                    className="animate-in fade-in-0 slide-in-from-bottom-1 duration-200"
                  >
                    {PRIVATE_SECTIONS.has(activeSection) ? (
                      <PrivateVaultGate><Suspense fallback={null}><VaultBackupControls /></Suspense><Suspense fallback={<LoadingSkeleton />}><Section sectionId={activeSection} /></Suspense></PrivateVaultGate>
                    ) : <Section sectionId={activeSection} {...({ sectionId: activeSection } as any)} />}
                  </div>
                </Suspense>
              </RouteErrorBoundary>
            </div>
            <PrintDocumentFooter section={activeSection} />
          </div>
        </main>
        <div className="hidden lg:block">
          <StatusBar />
        </div>
      </div>
      {/* Mobile bottom navigation */}
      <MobileBottomNav />
      <WorkspaceDirectory />
      {/* Instant photo/file/voice capture → AI import. User can hide this dock in Settings. */}
      {/* On phones the dock stays hidden; the bottom bar's Add button opens the same tools. */}
      <SnapCapture showDock={floatingCaptureDockVisible} />
      <Suspense fallback={null}>
        <VoiceCapture />
      </Suspense>
    </div>
  );
}
