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
import { DeviceStatusRecorder } from "@/components/DataSafetyPanels";
import { BackgroundIntelligence } from "@/hooks/useBackgroundIntelligence";

import { DashboardProvider, useDashboardOptional } from "@/contexts/DashboardContext";
import { useNavigationStore } from "@/stores/navigationStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { sectionFromHash } from "@/lib/workspaceCatalog";

import React, { Suspense, useEffect } from "react";
import { useA11yStore } from "@/stores/a11yStore";
import { lazyWithRetry as lazy } from "@/lib/lazyWithRetry";
import RouteErrorBoundary from "@/components/RouteErrorBoundary";
import GoogleTasksPage from "@/pages/GoogleTasksPage";
import SnapCapture from "@/components/SnapCapture";
import PrivateVaultGate from "@/components/PrivateVaultGate";
import VaultBackupControls from "@/components/VaultBackupControls";

const VoiceCapture = lazy(() => import("@/components/VoiceCapture"));

const DashboardHome = lazy(() => import("@/pages/DashboardHome"));
const TasksPage = lazy(() => import("@/pages/TasksPage"));
const WebsitesPage = lazy(() => import("@/pages/WebsitesPage"));
const WordPressManagementPage = lazy(() => import("@/pages/WordPressManagementPage"));
const GitHubPage = lazy(() => import("@/pages/GitHubPage"));
const BuildsPage = lazy(() => import("@/pages/BuildsPage"));
const AppsFunnelsPage = lazy(() => import("@/pages/AppsFunnelsPage"));
const AIPromptsPage = lazy(() => import("@/pages/AIPromptsPage"));
const LinksPage = lazy(() => import("@/pages/LinksPage"));
const NotesPage = lazy(() => import("@/pages/NotesPage"));
const FocusPage = lazy(() => import("@/pages/FocusPage"));
const FamilySchedulePage = lazy(() => import("@/pages/FamilySchedulePage"));
const CalendarPage = lazy(() => import("@/pages/CalendarPage"));
const ProjectsPage = lazy(() => import("@/pages/ProjectsPage"));
const SettingsPage = lazy(() => import("@/pages/SettingsPage"));
const PaymentsPage = lazy(() => import("@/pages/PaymentsPage"));
const IdeasPage = lazy(() => import("@/pages/IdeasPage"));
const CredentialsPage = lazy(() => import("@/pages/CredentialsPage"));
const FamilyVaultPage = lazy(() => import("@/pages/FamilyVaultPage"));
const SEOPage = lazy(() => import("@/pages/SEOPage"));
const CloudflarePage = lazy(() => import("@/pages/CloudflarePage"));
const VercelPage = lazy(() => import("@/pages/VercelPage"));
const HabitsPage = lazy(() => import("@/pages/HabitsPage"));
const ReviewPage = lazy(() => import("@/pages/ReviewPage"));
const NowTodayPage = lazy(() => import("@/pages/NowTodayPage"));
const DecisionsPage = lazy(() => import("@/pages/DecisionsPage"));
const ControlCenterPage = lazy(() => import("@/pages/ControlCenterPage"));
const IndustryPage = lazy(() => import("@/pages/IndustryPage"));
const MentionsPage = lazy(() => import("@/pages/MentionsPage"));
const AudiencePage = lazy(() => import("@/pages/AudiencePage"));
const RemindersPage = lazy(() => import("@/pages/RemindersPage"));
const CustomModulePage = lazy(() => import("@/pages/CustomModulePage"));
const DemoPage = lazy(() => import("@/pages/DemoPage"));

const sectionMap: Record<string, React.ComponentType<any> | React.LazyExoticComponent<any>> = {
  dashboard: DashboardHome,
  now: NowTodayPage,
  decisions: DecisionsPage,
  tasks: TasksPage,
  "google-tasks": GoogleTasksPage,
  websites: WebsitesPage,
  "wp-manage": WordPressManagementPage,
  github: GitHubPage,
  builds: BuildsPage,
  "apps-funnels": AppsFunnelsPage,
  links: LinksPage,
  "ai-prompts": AIPromptsPage,
  notes: NotesPage,
  focus: FocusPage,
  calendar: CalendarPage,
  "family-schedule": FamilySchedulePage,
  projects: ProjectsPage,
  settings: SettingsPage,
  payments: PaymentsPage,
  ideas: IdeasPage,
  credentials: CredentialsPage,
  "family-vault": FamilyVaultPage,
  seo: SEOPage,
  cloudflare: CloudflarePage,
  vercel: VercelPage,
  habits: HabitsPage,
  review: ReviewPage,
  "control-center": ControlCenterPage,
  industry: IndustryPage,
  mentions: MentionsPage,
  audience: AudiencePage,
  reminders: RemindersPage,
  demo: DemoPage,
};

// A bookmarked #section=… link selects its section before the first render
// (client only). Otherwise the persisted section, usually Today, is downloaded
// and started first and WorkspaceNavigationEffects switches away afterwards.
// The same validation (catalog id or custom module) as readLocation applies.
if (typeof window !== "undefined") {
  const fromHash = sectionFromHash(window.location.hash);
  if (fromHash && fromHash !== useNavigationStore.getState().activeSection) {
    useNavigationStore.getState().setActiveSection(fromHash);
  }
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
      <DeviceStatusRecorder />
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
                    {activeSection === "credentials" || activeSection === "family-vault" ? (
                      <PrivateVaultGate><VaultBackupControls /><Suspense fallback={<LoadingSkeleton />}><Section sectionId={activeSection} /></Suspense></PrivateVaultGate>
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
