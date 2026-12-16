import { useMemo, useState } from "react";
import { Radar, RefreshCw } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import OwnerUnlock from "@/components/OwnerUnlock";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { REGISTRY } from "@/lib/controlRoom/registry.data";
import {
  buildActions,
  buildKpis,
  buildLaunchpadRows,
  DEFAULT_WEEKLY_INTERVENTIONS,
} from "@/lib/controlRoom/model";
import { PILOT_SITES, SEED_DOMAINS } from "@/lib/controlRoom/sites";
import RepositoryDock from "@/components/controlroom/RepositoryDock";
import { KpiStrip, TopActions } from "@/components/controlroom/Actions";
import UrlIntelligence, { ArchitectureWorkspace } from "@/components/controlroom/UrlIntelligence";
import { useUrlTable } from "@/components/controlroom/useUrlTable";
import { useControlRoom } from "@/components/controlroom/useControlRoom";
import { HermesWorkspace } from "@/components/controlroom/HermesWorkspace";
import {
  ConnectionsWorkspace,
  DemandWorkspace,
  ExecutionWorkspace,
  ExperimentsWorkspace,
  PortfolioWorkspace,
  RecoveryWorkspace,
  ResultsWorkspace,
  TodayWorkspace,
  WorkspacePanel,
} from "@/components/controlroom/Workspaces";

const TABS = [
  ["today", "Today"],
  ["hermes", "Hermes"],
  ["portfolio", "Portfolio"],
  ["urls", "URL intelligence"],
  ["architecture", "Architecture"],
  ["demand", "Search demand"],
  ["recovery", "Recovery"],
  ["experiments", "Experiments"],
  ["execution", "Execution"],
  ["results", "Results"],
  ["connections", "Connections"],
] as const;
type Tab = (typeof TABS)[number][0];

export default function GrowthControlRoomPage() {
  const { launchpad, deployments, evidence, coordination, hermes, refresh, accessDenied, loading } =
    useControlRoom();
  const [site, setSite] = useState<string>("all");
  const [tab, setTab] = useState<Tab>("today");
  const urlTable = useUrlTable();

  const sites = useMemo(() => {
    const live = (evidence.data?.sites ?? []).filter((s) => !s.disabled).map((s) => s.site);
    return [...new Set([...PILOT_SITES, ...live, ...SEED_DOMAINS])];
  }, [evidence.data]);
  const rows = useMemo(
    () => buildLaunchpadRows(REGISTRY, launchpad.data, deployments.data),
    [launchpad.data, deployments.data],
  );
  const kpis = useMemo(() => buildKpis(evidence.data, site), [evidence.data, site]);
  const actions = useMemo(
    () =>
      buildActions(
        evidence.data,
        coordination.data,
        launchpad.data,
        deployments.data,
        REGISTRY,
        site,
        50,
      ),
    [evidence.data, coordination.data, launchpad.data, deployments.data, site],
  );
  const openSite = (s: string) => {
    setSite(s);
    setTab("urls");
    void urlTable.fetchSite(s);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Radar}
        eyebrow="Growth / Portfolio control room"
        title="Growth control room"
        subtitle="Every repository, its live status and the verified evidence behind the next three interventions. Read-only: changes run in the engine that owns them."
        actions={
          <button
            type="button"
            onClick={() => refresh(true)}
            disabled={loading}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-60"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} aria-hidden /> Refresh
          </button>
        }
      />
      {accessDenied && <OwnerUnlock onUnlocked={() => refresh(true)} />}
      <RepositoryDock rows={rows} site={site} sites={sites} onSite={setSite} />
      <section aria-labelledby="cr-kpis" className="space-y-2">
        <h2 id="cr-kpis" className="sr-only">
          Verified KPIs
        </h2>
        <KpiStrip kpis={kpis} />
      </section>
      <TopActions actions={actions} limit={DEFAULT_WEEKLY_INTERVENTIONS} />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <TabsList className="h-auto w-max flex-nowrap gap-1 rounded-xl p-1">
            {TABS.map(([id, label]) => (
              <TabsTrigger key={id} value={id} className="whitespace-nowrap text-xs sm:text-sm">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="today">
          <WorkspacePanel>
            <TodayWorkspace actions={actions} />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="hermes">
          <WorkspacePanel>
            <HermesWorkspace
              hermes={hermes.data}
              savedAt={hermes.savedAt}
              error={hermes.error}
              loading={hermes.loading}
            />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="portfolio">
          <WorkspacePanel>
            <PortfolioWorkspace
              evidence={evidence.data}
              coordination={coordination.data}
              site={site}
              onOpenSite={openSite}
            />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="urls">
          <WorkspacePanel>
            <UrlIntelligence key={site} sites={sites} site={site} state={urlTable} />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="architecture">
          <WorkspacePanel>
            <ArchitectureWorkspace table={urlTable.table} />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="demand">
          <WorkspacePanel>
            <DemandWorkspace evidence={evidence.data} site={site} />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="recovery">
          <WorkspacePanel>
            <RecoveryWorkspace evidence={evidence.data} site={site} />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="experiments">
          <WorkspacePanel>
            <ExperimentsWorkspace evidence={evidence.data} />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="execution">
          <WorkspacePanel>
            <ExecutionWorkspace
              launchpad={launchpad.data}
              evidence={evidence.data}
              coordination={coordination.data}
              registry={REGISTRY}
            />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="results">
          <WorkspacePanel>
            <ResultsWorkspace evidence={evidence.data} site={site} />
          </WorkspacePanel>
        </TabsContent>
        <TabsContent value="connections">
          <WorkspacePanel>
            <ConnectionsWorkspace
              adapters={[
                {
                  label: "GitHub repositories and Actions",
                  adapter: launchpad.data?.adapter ?? null,
                  savedAt: launchpad.savedAt,
                  error: launchpad.error,
                },
                {
                  label: "Deployment URL checks",
                  adapter: deployments.data?.adapter ?? null,
                  savedAt: deployments.savedAt,
                  error: deployments.error,
                },
                {
                  label: "Index Engine evidence",
                  adapter: evidence.data?.adapter ?? null,
                  savedAt: evidence.savedAt,
                  error: evidence.error,
                },
                {
                  label: "Engine coordination files",
                  adapter: coordination.data?.adapter ?? null,
                  savedAt: coordination.savedAt,
                  error: coordination.error,
                },
                {
                  label: "Hermes control plane",
                  adapter: hermes.data?.adapter ?? null,
                  savedAt: hermes.savedAt,
                  error: hermes.error,
                },
              ]}
            />
          </WorkspacePanel>
        </TabsContent>
      </Tabs>
    </div>
  );
}
