import "@/components/websites/portfolio-aurora.css";
import { useTasks, useWebsites } from "@/hooks/useTableData";
import { useEffect, useMemo, useRef, useState } from "react";
import WordPressSiteCard from "@/components/websites/WordPressSiteCard";
import WordPressFleetTable from "@/components/websites/WordPressFleetTable";
import { useServerFn } from "@tanstack/react-start";
import { probeWordPressSites } from "@/lib/wpProbe.functions";
import type { WpProbe } from "@/lib/wpProbe";
import { latestCoreVersion, withPluginUpdates, type PluginWithUpdate } from "@/lib/wpPluginUpdates";
import { fleetRow, pool } from "@/lib/wpFleet";
import { readOwnerPasscode } from "@/lib/ownerPasscode";
import { readSnapshot, writeSnapshot } from "@/lib/snapshotCache";
import {
  criticalHealthCount,
  pluginUpdateCount,
  scoreWpSite,
  wpConnection,
  type WpSiteSnapshot,
} from "@/lib/wpScores";
import { summarizeTasks, tasksForSite } from "@/lib/portfolioInsights";
import {
  Globe,
  Activity,
  Shield,
  Puzzle,
  Palette,
  Search,
  Users,
  FileText,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  RefreshCw,
  Key,
  ExternalLink,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  Zap,
  ArrowLeft,
  Server,
  Clock,
  Gauge,
  Save,
} from "lucide-react";
import { toast } from "sonner";
import { deduplicateTable } from "@/lib/dedup";

import { useNavigationStore } from "@/stores/navigationStore";
import {
  loadCreds,
  setCred,
  clearCred,
  normalizeUrl,
  checkHealth,
  checkSeo,
  fetchPlugins,
  fetchThemes,
  fetchCurrentUser,
  fetchSiteHealthTests,
  fetchUsers,
  fetchPostsCount,
  fetchPagesCount,
  fetchCommentsCount,
  setPluginStatus,
  type HealthResult,
  type SeoResult,
  type WpPlugin,
  type WpTheme,
  type WpCurrentUser,
  type SiteHealthTest,
  type WpPendingComment,
  fetchDraftCount,
  fetchPendingPostCount,
  fetchPendingCommentCount,
  fetchUserCount,
  fetchLatestPostDate,
  fetchPendingComments,
  moderateComment,
} from "@/lib/wpClient";
import ConfirmDialog, { useConfirmDialog } from "@/components/ConfirmDialog";
import { wpAttention, settledValue } from "@/lib/wpAttention";

// ─── Types ──────────────────────────────────────────────────────────────────

type SiteStatus = {
  health?: HealthResult;
  seo?: SeoResult;
  plugins?: PluginWithUpdate[];
  /** Server-side public evidence (no browser CORS limits). */
  probe?: WpProbe;
  themes?: WpTheme[];
  users?: any[];
  currentUser?: WpCurrentUser;
  siteHealth?: SiteHealthTest[];
  counts?: { posts: number; pages: number; comments: number };
  /** Extra counts WordPress reported; null = this check failed (not zero). */
  extra?: {
    drafts: number | null;
    pendingPosts: number | null;
    pendingComments: number | null;
    users: number | null;
    latestPost: string | null | undefined;
  };
  pendingComments?: WpPendingComment[];
  /** Checks that failed while others succeeded. */
  partialErrors?: string[];
  loading?: boolean;
  authError?: string;
  lastChecked?: string;
};

type Tab = "overview" | "health" | "plugins" | "themes" | "security" | "seo" | "content";

// ─── Helpers ────────────────────────────────────────────────────────────────

const FLEET_CACHE_KEY = "private:wp-fleet-v1";
const STALE_MS = 6 * 3_600_000;

/** Server probe results replace browser SEO checks, which CORS usually blocks. */
function seoFromProbe(p: WpProbe): SeoResult {
  return {
    hasSitemap: Boolean(p.sitemapUrl),
    sitemapUrl: p.sitemapUrl ?? undefined,
    hasRobots: Boolean(p.robots?.found),
    robotsAllowsAll: p.robots?.found ? !p.robots.blocksAll : null,
    title: p.title ?? undefined,
    description: p.description ?? undefined,
    ogTitle: p.ogTitle ?? undefined,
    ogImage: p.ogImage ?? undefined,
    canonical: p.canonical ?? undefined,
    errors: [p.error, p.noindex ? "Homepage is set to noindex" : null].filter(Boolean) as string[],
  };
}

const Score = ({ value, label }: { value: number | null; label: string }) => {
  const color = value === null ? "text-muted-foreground" : value >= 80 ? "text-emerald-500" : value >= 50 ? "text-amber-500" : "text-red-500";
  const bg = value === null ? "bg-secondary/50" : value >= 80 ? "bg-emerald-500/10" : value >= 50 ? "bg-amber-500/10" : "bg-red-500/10";
  return (
    <div className={`p-3 rounded-xl ${bg} border border-border/30`}>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold">
        {label}
      </div>
      <div className={`text-2xl font-extrabold ${color} mt-1`}>{value === null ? "—" : value}</div>
      <div className="mt-1 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
        {value === null ? "Needs evidence" : "Observed"}
      </div>
    </div>
  );
};

const StatusPill = ({ ok, label }: { ok: boolean | null | undefined; label: string }) => (
  <span
    className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-semibold border ${
      ok === true
        ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20"
        : ok === false
          ? "bg-red-500/10 text-red-600 border-red-500/20"
          : "bg-muted text-muted-foreground border-border"
    }`}
  >
    {ok === true ? (
      <CheckCircle2 size={11} />
    ) : ok === false ? (
      <XCircle size={11} />
    ) : (
      <Clock size={11} />
    )}
    {label}
  </span>
);

// ─── Component ──────────────────────────────────────────────────────────────

export default function WordPressManagementPage() {
  const websites = useWebsites();
  const tasks = useTasks();
  const { setActiveSection } = useNavigationStore();
  const inflight = useRef(new Set<string>());
  const statusesRef = useRef<Record<string, SiteStatus>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [statuses, setStatuses] = useState<Record<string, SiteStatus>>({});
  const [credsMap, setCredsMap] = useState(loadCreds());
  const [showAuth, setShowAuth] = useState(false);
  const [authForm, setAuthForm] = useState({ username: "", appPassword: "" });
  const [revealPwd, setRevealPwd] = useState(false);
  const [restored, setRestored] = useState(false);
  const [latestCore, setLatestCore] = useState<string | null>(null);
  const [fleetView, setFleetView] = useState<"table" | "cards">("table");
  const probe = useServerFn(probeWordPressSites);

  // Paint instantly from this device's last checks; refresh only what is stale.
  useEffect(() => {
    let alive = true;
    void readSnapshot<Record<string, SiteStatus>>(FLEET_CACHE_KEY).then((hit) => {
      if (!alive) return;
      if (hit?.value) {
        const clean = Object.fromEntries(Object.entries(hit.value).map(([k, v]) => [k, { ...v, loading: false }]));
        statusesRef.current = { ...clean, ...statusesRef.current };
        setStatuses((s) => ({ ...clean, ...s }));
      }
      setRestored(true);
    });
    void latestCoreVersion().then((v) => alive && setLatestCore(v));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!restored) return;
    const t = setTimeout(() => {
      const keep = Object.fromEntries(
        Object.entries(statuses).map(([k, v]) => [k, { ...v, loading: false, pendingComments: v.pendingComments?.slice(0, 20) }]),
      );
      void writeSnapshot(FLEET_CACHE_KEY, keep);
    }, 800);
    return () => clearTimeout(t);
  }, [statuses, restored]);

  async function probeOne(url: string): Promise<WpProbe | undefined> {
    if (!readOwnerPasscode()) return undefined;
    try {
      return (await probe({ data: { urls: [url] } }))[0];
    } catch {
      return undefined;
    }
  }

  // WordPress management must never include unrelated web properties.
  const wpSites = useMemo(
    () =>
      websites.filter(
        (w) =>
          w.status !== "archived" &&
          Boolean(w.wpAdminUrl || w.tags?.some((tag) => tag.toLowerCase() === "wordpress")),
      ),
    [websites],
  );

  const selected = wpSites.find((w) => w.id === selectedId) || null;
  const selectedCred = selected ? credsMap[selected.id] : null;
  const confirmDialog = useConfirmDialog();
  const selectedStatus = selected ? statuses[selected.id] || {} : {};

  useEffect(() => {
    if (!selectedId && wpSites.length) setSelectedId(wpSites[0].id);
  }, [wpSites, selectedId]);

  useEffect(() => {
    if (selected && !selectedStatus.health && !selectedStatus.loading) {
      runQuickCheck(selected.id, selected.url);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    statusesRef.current = statuses;
  }, [statuses]);

  // Public evidence (reachability, HTTPS, WordPress detection, SEO basics) is cheap and
  // needs no login, so every WordPress card gets it on open. Authenticated checks stay manual.
  useEffect(() => {
    if (!restored) return;
    let cancelled = false;
    const stale = wpSites.filter((site) => {
      const st = statusesRef.current[site.id];
      return !st?.health || !st.lastChecked || Date.now() - Date.parse(st.lastChecked) > STALE_MS;
    });
    void pool(stale, 4, async (site) => {
      if (!cancelled) await runQuickCheck(site.id, site.url);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wpSites.length, restored]);

  // ─── Auth handlers ────────────────────────────────────────────

  const openAuth = () => {
    if (!selected) return;
    setAuthForm({
      username: selectedCred?.username || selected.wpUsername || "",
      appPassword: selectedCred?.appPassword || "",
    });
    setShowAuth(true);
  };

  const saveAuth = () => {
    if (!selected) return;
    if (!authForm.username || !authForm.appPassword) {
      toast.error("Username and Application Password required");
      return;
    }
    setCred(selected.id, authForm.username, authForm.appPassword);
    setCredsMap(loadCreds());
    setShowAuth(false);
    toast.success("Credentials saved locally");
    runFullCheck(selected.id, selected.url);
  };

  const removeAuth = () => {
    if (!selected) return;
    clearCred(selected.id);
    setCredsMap(loadCreds());
    setStatuses((s) => ({
      ...s,
      [selected.id]: {
        ...s[selected.id],
        plugins: undefined,
        themes: undefined,
        users: undefined,
        counts: undefined,
      },
    }));
    toast.success("Credentials cleared");
  };

  // ─── Check runners ─────────────────────────────────────────────

  async function runQuickCheck(id: string, url: string) {
    if (inflight.current.has(id)) return;
    inflight.current.add(id);
    setStatuses((s) => ({ ...s, [id]: { ...s[id], loading: true } }));
    try {
      const [health, p] = await Promise.all([checkHealth(url), probeOne(url)]);
      const seo = p?.ok ? seoFromProbe(p) : await checkSeo(url);
      if (p?.wpVersion) health.wpVersion = p.wpVersion;
      setStatuses((s) => ({
        ...s,
        [id]: { ...s[id], health, seo, probe: p ?? s[id]?.probe, loading: false, lastChecked: new Date().toISOString() },
      }));
    } finally {
      inflight.current.delete(id);
    }
  }

  async function runFullCheck(id: string, url: string) {
    const cred = loadCreds()[id];
    setStatuses((s) => ({ ...s, [id]: { ...s[id], loading: true, authError: undefined } }));

    const [health, p] = await Promise.all([checkHealth(url), probeOne(url)]);
    const seo = p?.ok ? seoFromProbe(p) : await checkSeo(url);
    if (p?.wpVersion) health.wpVersion = p.wpVersion;
    let next: SiteStatus = {
      ...statusesRef.current[id],
      health,
      seo,
      probe: p ?? statusesRef.current[id]?.probe,
      loading: true,
      lastChecked: new Date().toISOString(),
    };
    setStatuses((s) => ({ ...s, [id]: next }));

    if (cred?.username && cred?.appPassword) {
      try {
        const currentUser = await fetchCurrentUser(url, cred);
        // Each check settles on its own: one forbidden endpoint never hides the others.
        const r = await Promise.allSettled([
          fetchPlugins(url, cred),
          fetchThemes(url, cred),
          fetchUsers(url, cred),
          fetchSiteHealthTests(url, cred),
          fetchPostsCount(url, cred),
          fetchPagesCount(url, cred),
          fetchCommentsCount(url, cred),
          fetchDraftCount(url, cred),
          fetchPendingPostCount(url, cred),
          fetchPendingCommentCount(url, cred),
          fetchUserCount(url, cred),
          fetchLatestPostDate(url, cred),
          fetchPendingComments(url, cred),
        ]);
        const names = ["Plugins", "Themes", "Users", "Site Health", "Posts", "Pages", "Comments",
          "Drafts", "Pending posts", "Pending comments", "User count", "Latest post", "Comment queue"];
        const partialErrors = r.flatMap((x, i) =>
          x.status === "rejected" ? [names[i] + ": " + ((x.reason as Error)?.message || "failed")] : [],
        );
        const rawPlugins = settledValue(r[0]);
        let plugins: PluginWithUpdate[] | null = rawPlugins;
        if (rawPlugins) {
          try {
            plugins = await withPluginUpdates(rawPlugins);
          } catch {
            partialErrors.push("Plugin updates: WordPress.org could not be reached");
          }
        }
        const posts = settledValue(r[4]);
        const pages = settledValue(r[5]);
        const comments = settledValue(r[6]);
        next = {
          ...next,
          currentUser,
          plugins: plugins ?? next.plugins,
          themes: settledValue(r[1]) ?? next.themes,
          users: settledValue(r[2]) ?? next.users,
          siteHealth: settledValue(r[3]) ?? next.siteHealth,
          counts:
            posts != null && pages != null && comments != null
              ? { posts, pages, comments }
              : next.counts,
          extra: {
            drafts: settledValue(r[7]),
            pendingPosts: settledValue(r[8]),
            pendingComments: settledValue(r[9]),
            users: settledValue(r[10]),
            latestPost: r[11].status === "fulfilled" ? r[11].value : undefined,
          },
          pendingComments: settledValue(r[12]) ?? undefined,
          partialErrors,
          loading: false,
          authError: undefined,
        };
        setStatuses((s) => ({ ...s, [id]: next }));
        if (partialErrors.length)
          toast.warning(partialErrors.length + " check(s) could not be read — see the site panel");
        else toast.success("All checks complete");
      } catch (e: any) {
        next = { ...next, loading: false, authError: e.message };
        setStatuses((s) => ({ ...s, [id]: next }));
        toast.error("Auth check failed: " + e.message);
      }
    } else {
      setStatuses((s) => ({ ...s, [id]: { ...next, loading: false } }));
    }
  }

  async function checkAllSites() {
    toast.info(`Checking ${wpSites.length} WordPress sites, 3 at a time…`);
    await pool(wpSites, 3, async (site) => {
      const cred = loadCreds()[site.id];
      if (cred?.username && cred?.appPassword) await runFullCheck(site.id, site.url);
      else await runQuickCheck(site.id, site.url);
    });
    toast.success("Portfolio WordPress checks complete", {
      description: "Authenticated sites received full checks; unconnected sites received public evidence checks only.",
    });
  }

  async function togglePlugin(pl: WpPlugin) {
    if (!selected || !selectedCred) return;
    const site = selected;
    const cred = selectedCred;
    const newStatus = pl.status === "active" ? "inactive" : "active";
    confirmDialog.confirm({
      title: `${newStatus === "active" ? "Activate" : "Deactivate"} ${pl.name}?`,
      description: `This changes the plugin on ${site.name} right away. Plugin changes can affect how the live site works.`,
      confirmLabel: newStatus === "active" ? "Activate" : "Deactivate",
      onConfirm: async () => {
        try {
          const updated = await setPluginStatus(site.url, cred, pl.plugin, newStatus);
          if ((updated as { status?: string } | null)?.status !== newStatus) {
            toast.error("WordPress did not confirm the change. Refresh before trying again.");
          } else {
            toast.success(`${pl.name} ${newStatus === "active" ? "activated" : "deactivated"}`);
          }
          void runFullCheck(site.id, site.url);
        } catch (e: any) {
          toast.error("Plugin change could not be confirmed: " + e.message);
        }
      },
    });
  }

  function moderate(comment: WpPendingComment, status: "approved" | "spam") {
    if (!selected || !selectedCred) return;
    const site = selected;
    const cred = selectedCred;
    confirmDialog.confirm({
      title: status === "approved" ? "Approve this comment?" : "Mark this comment as spam?",
      description: `Comment by ${comment.author_name || "unknown"} on ${site.name}.`,
      confirmLabel: status === "approved" ? "Approve" : "Mark spam",
      onConfirm: async () => {
        try {
          const confirmed = await moderateComment(site.url, cred, comment.id, status);
          if (confirmed !== status) toast.error("WordPress did not confirm the change.");
          else toast.success(status === "approved" ? "Comment approved" : "Marked as spam");
          setStatuses((s) => {
            const cur = s[site.id] || {};
            const list = (cur.pendingComments || []).filter((c) => c.id !== comment.id);
            const pc = cur.extra?.pendingComments;
            return {
              ...s,
              [site.id]: {
                ...cur,
                pendingComments: list,
                extra: cur.extra
                  ? { ...cur.extra, pendingComments: pc != null && confirmed === status ? Math.max(0, pc - 1) : (pc ?? null) }
                  : cur.extra,
              },
            };
          });
        } catch (e: any) {
          toast.error("Could not update the comment: " + e.message);
        }
      },
    });
  }

  // ─── Score calculations ────────────────────────────────────────

  const scores = useMemo(() => scoreWpSite(selectedStatus), [selectedStatus]);

  const pluginUpdates =
    selectedStatus.plugins?.filter((p) => p.update && p.update !== "none") || [];

  const fleet = useMemo(() => {
    const rows = wpSites.map((site) => {
      const snapshot: WpSiteSnapshot = statuses[site.id] || {};
      const connection = wpConnection(snapshot, !!credsMap[site.id]);
      return {
        site,
        snapshot,
        connection,
        taskSummary: summarizeTasks(tasksForSite(site, tasks)),
        scores: scoreWpSite(snapshot),
      };
    });
    const table = rows.map(({ site, snapshot }) => {
      const st = snapshot as SiteStatus;
      return fleetRow(
        {
          id: site.id,
          name: site.name,
          url: normalizeUrl(site.url),
          hasCredentials: Boolean(credsMap[site.id]),
          reachable: st.health?.reachable,
          isWordPress: st.health?.isWordPress,
          protocol: st.health?.protocol,
          responseMs: st.health?.responseMs,
          authError: st.authError,
          plugins: st.plugins,
          failedHealthTests: st.siteHealth ? st.siteHealth.filter((t) => t.status !== "good").length : null,
          pendingComments: st.extra?.pendingComments ?? null,
          pendingPosts: st.extra?.pendingPosts ?? null,
          drafts: st.extra?.drafts ?? null,
          latestPost: st.extra?.latestPost,
          probe: st.probe ?? null,
          lastChecked: st.lastChecked,
        },
        latestCore,
      );
    });
    const healthScores = rows.map((row) => row.scores.health).filter((value): value is number => value !== null);
    return {
      rows,
      table,
      checked: rows.filter((row) => row.snapshot.health).length,
      online: rows.filter((row) => row.snapshot.health?.reachable).length,
      verified: rows.filter((row) => row.connection === "verified").length,
      updates: rows.reduce((sum, row) => sum + pluginUpdateCount(row.snapshot.plugins), 0),
      critical: rows.reduce((sum, row) => sum + criticalHealthCount(row.snapshot.siteHealth), 0),
      avgHealth: healthScores.length
        ? Math.round(healthScores.reduce((sum, value) => sum + value, 0) / healthScores.length)
        : null,
    };
  }, [wpSites, statuses, credsMap, tasks, latestCore]);
  const loadingIds = useMemo(
    () => new Set(Object.entries(statuses).filter(([, v]) => v.loading).map(([k]) => k)),
    [statuses],
  );
  const openSite = (id: string) => {
    setSelectedId(id);
    setTab("overview");
    document.getElementById("wp-detail")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const checkSite = (id: string) => {
    const site = wpSites.find((w) => w.id === id);
    if (!site) return;
    const cred = credsMap[site.id];
    if (cred?.username && cred?.appPassword) void runFullCheck(site.id, site.url);
    else void runQuickCheck(site.id, site.url);
  };

  // ─── Render ────────────────────────────────────────────────────

  if (!wpSites.length) {
    return (
      <div className="text-center py-20">
        <Globe size={48} className="mx-auto text-muted-foreground mb-4" />
        <h2 className="text-xl font-bold">No websites yet</h2>
        <p className="text-muted-foreground mt-2">
          Add a website in My Websites to manage it here.
        </p>
        <button
          onClick={() => setActiveSection("websites")}
          className="mt-4 px-4 py-2 rounded-lg bg-primary text-primary-foreground font-semibold"
        >
          Go to My Websites
        </button>
      </div>
    );
  }

  return (
    <div className="pf-root space-y-5">
      {/* ─── Header ─── */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setActiveSection("websites")}
            className="p-2 rounded-lg hover:bg-muted transition-colors"
          >
            <ArrowLeft size={16} />
          </button>
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight flex items-center gap-2">
              <Zap className="text-primary" size={22} />
              WordPress Management
            </h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Evidence-based health, plugins, themes, security, SEO and content across verified WordPress properties. Authenticated checks use core REST API + Application Passwords.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={async () => {
              const n = await deduplicateTable("websites");
              toast.success(
                n > 0 ? `Merged ${n} duplicate site${n === 1 ? "" : "s"}` : "No duplicates found",
              );
            }}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-secondary text-muted-foreground hover:text-foreground text-xs font-semibold"
          >
            <Activity size={14} /> Merge duplicates
          </button>
          <button
            onClick={checkAllSites}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90"
          >
            <Activity size={14} /> Run All Checks
          </button>
        </div>
      </div>

      {/* ─── WordPress fleet: one evidence card per site ─── */}
      <section className="space-y-4" aria-labelledby="wp-fleet-title">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="wp-fleet-title" className="pf-section-h">
              <Globe size={14} aria-hidden /> WordPress fleet
            </h2>
            <p className="pf-note mt-1">
              Every WordPress site with its live evidence, connection state and next move. Select a card to open its full panel.
            </p>
          </div>
          <div className="pf-note flex flex-wrap gap-x-4 gap-y-1 font-bold">
            <span>{fleet.rows.length} sites</span>
            <span>
              {fleet.online}/{fleet.checked} online
            </span>
            <span>{fleet.verified} REST verified</span>
            <span>{fleet.updates} plugin updates</span>
            <span>{fleet.critical} critical issues</span>
            <span>Avg health {fleet.avgHealth ?? "—"}</span>
          </div>
        </div>

        <div className="flex gap-1.5">
          {(["table", "cards"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setFleetView(v)}
              aria-pressed={fleetView === v}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${fleetView === v ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground"}`}
            >
              {v === "table" ? "Fleet table" : "Cards"}
            </button>
          ))}
          {!readOwnerPasscode() && (
            <span className="self-center text-[11px] text-muted-foreground">
              Unlock owner access to read WordPress/PHP versions and SEO tags without browser limits.
            </span>
          )}
        </div>

        {fleetView === "table" && (
          <WordPressFleetTable rows={fleet.table} latestCore={latestCore} loadingIds={loadingIds} onOpen={openSite} onCheck={checkSite} />
        )}

        {fleetView === "cards" && fleet.rows.length > 0 && (
          <div className="pf-grid">
            {fleet.rows.map(({ site, snapshot, connection, taskSummary }) => (
              <WordPressSiteCard
                key={site.id}
                site={site}
                snapshot={snapshot}
                connection={connection}
                openTasks={taskSummary.open}
                nextTaskTitle={taskSummary.next?.title ?? null}
                selected={site.id === selectedId}
                onSelect={() => {
                  setSelectedId(site.id);
                  setTab("overview");
                  document.getElementById("wp-detail")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                onCheck={() => {
                  const cred = credsMap[site.id];
                  if (cred?.username && cred?.appPassword) void runFullCheck(site.id, site.url);
                  else void runQuickCheck(site.id, site.url);
                }}
              />
            ))}
          </div>
        )}
      </section>

      <div id="wp-detail" className="grid grid-cols-12 gap-5">
        {/* ─── Site list ─── */}
        <aside className="col-span-12 lg:col-span-3 space-y-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground px-2 mb-2">
            Websites ({wpSites.length})
          </div>
          {wpSites.map((site) => {
            const st = statuses[site.id];
            const active = site.id === selectedId;
            return (
              <button
                key={site.id}
                onClick={() => setSelectedId(site.id)}
                className={`w-full text-left px-3 py-2.5 rounded-xl border transition-all ${
                  active
                    ? "bg-primary/10 border-primary/30 ring-1 ring-primary/20"
                    : "bg-card border-border/30 hover:bg-muted/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-sm truncate">{site.name}</div>
                  {st?.loading ? (
                    <Loader2 size={12} className="animate-spin text-muted-foreground" />
                  ) : st?.health?.reachable ? (
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  ) : st?.health ? (
                    <span className="w-2 h-2 rounded-full bg-red-500" />
                  ) : null}
                </div>
                <div className="text-[10px] text-muted-foreground truncate font-mono mt-0.5">
                  {site.url.replace(/^https?:\/\//, "")}
                </div>
              </button>
            );
          })}
        </aside>

        {/* ─── Main panel ─── */}
        <main className="col-span-12 lg:col-span-9 space-y-4">
          {selected && (
            <>
              {/* Site header */}
              <div className="bg-card border border-border/30 rounded-2xl p-4">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold">{selected.name}</h2>
                      <a
                        href={normalizeUrl(selected.url)}
                        target="_blank"
                        rel="noopener"
                        className="text-muted-foreground hover:text-primary"
                      >
                        <ExternalLink size={14} />
                      </a>
                    </div>
                    <div className="text-xs text-muted-foreground font-mono">{selected.url}</div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {selectedCred ? (
                      <>
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-600 text-[11px] font-semibold border border-emerald-500/20">
                          <Lock size={11} /> REST authenticated
                        </span>
                        <button
                          onClick={openAuth}
                          className="px-2.5 py-1.5 rounded-lg bg-secondary text-xs font-semibold hover:bg-muted"
                        >
                          <Key size={12} className="inline mr-1" /> Update
                        </button>
                        <button
                          onClick={removeAuth}
                          className="px-2.5 py-1.5 rounded-lg bg-secondary text-xs font-semibold hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                        >
                          Clear
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={openAuth}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold"
                      >
                        <Unlock size={12} /> Connect with App Password
                      </button>
                    )}
                    <button
                      onClick={() => runFullCheck(selected.id, selected.url)}
                      disabled={selectedStatus.loading}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-secondary text-xs font-semibold hover:bg-muted disabled:opacity-50"
                    >
                      {selectedStatus.loading ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <RefreshCw size={12} />
                      )}
                      Run All Checks
                    </button>
                  </div>
                </div>

                {selectedStatus.authError && (
                  <div className="mt-3 p-2.5 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-600">
                    <AlertTriangle size={12} className="inline mr-1" /> {selectedStatus.authError}
                  </div>
                )}

                {(() => {
                  const st = selectedStatus;
                  const items = wpAttention({
                    reachable: st.health?.reachable,
                    isWordPress: st.health?.isWordPress,
                    protocol: st.health?.protocol,
                    responseMs: st.health?.responseMs,
                    hasCredentials: Boolean(selectedCred),
                    authError: st.authError,
                    pluginUpdates: st.plugins ? st.plugins.filter((p) => p.update && p.update !== "none").length : null,
                    inactivePlugins: st.plugins ? st.plugins.filter((p) => p.status !== "active").length : null,
                    pendingComments: st.extra?.pendingComments ?? null,
                    pendingPosts: st.extra?.pendingPosts ?? null,
                    latestPost: st.extra?.latestPost,
                    failedHealthTests: st.siteHealth
                      ? st.siteHealth.filter((t: any) => t?.status && t.status !== "good").length
                      : null,
                  });
                  if (!st.lastChecked) return null;
                  const base = selected.url.replace(/\/+$/, "");
                  return (
                    <div className="mt-3 space-y-3">
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                        {[
                          ["Drafts", st.extra?.drafts],
                          ["Pending posts", st.extra?.pendingPosts],
                          ["Pending comments", st.extra?.pendingComments],
                          ["Users", st.extra?.users],
                          [
                            "Latest post",
                            st.extra?.latestPost === undefined
                              ? null
                              : st.extra.latestPost
                                ? new Date(st.extra.latestPost).toLocaleDateString()
                                : "None",
                          ],
                        ].map(([label, value]) => (
                          <div key={String(label)} className="rounded-xl border border-border/40 bg-secondary/30 px-3 py-2">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</div>
                            <div className="text-sm font-semibold tabular-nums">
                              {value == null ? <span className="text-muted-foreground">{selectedCred ? "Not readable" : "Needs password"}</span> : String(value)}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="rounded-xl border border-border/40 p-3">
                        <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                          Needs attention · {items.length}
                        </p>
                        {items.length ? (
                          <ul className="space-y-1 text-xs">
                            {items.map((it) => (
                              <li key={it.text} className="flex gap-2">
                                <span className={"mt-1 h-1.5 w-1.5 shrink-0 rounded-full " + (it.tone === "bad" ? "bg-destructive" : it.tone === "warn" ? "bg-warning" : "bg-primary")} />
                                {it.text}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-xs text-muted-foreground">Nothing found that needs attention in this check.</p>
                        )}
                        {st.partialErrors && st.partialErrors.length > 0 && (
                          <p className="mt-2 text-[11px] text-muted-foreground">
                            Not readable with this password: {st.partialErrors.join(" · ")}
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                          {[
                            ["Updates", "/wp-admin/update-core.php"],
                            ["Plugins", "/wp-admin/plugins.php"],
                            ["Site Health", "/wp-admin/site-health.php"],
                            ["Comments", "/wp-admin/edit-comments.php?comment_status=moderated"],
                            ["Drafts", "/wp-admin/edit.php?post_status=draft"],
                          ].map(([label, path]) => (
                            <a key={label} href={base + path} target="_blank" rel="noopener noreferrer" className="rounded-full border border-border/50 px-2.5 py-1 hover:bg-secondary">
                              {label} ↗
                            </a>
                          ))}
                        </div>
                      </div>
                      {st.pendingComments && st.pendingComments.length > 0 && (
                        <div className="rounded-xl border border-border/40 p-3">
                          <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                            Comments waiting for moderation
                          </p>
                          <ul className="divide-y divide-border/40">
                            {st.pendingComments.map((c) => (
                              <li key={c.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-xs">
                                <div className="min-w-0 flex-[1_1_220px]">
                                  <p className="font-semibold">
                                    {c.author_name || "Anonymous"}{" "}
                                    <span className="font-normal text-muted-foreground">
                                      · {c.date_gmt ? new Date(c.date_gmt + "Z").toLocaleDateString() : ""}
                                    </span>
                                  </p>
                                  <p className="line-clamp-2 text-muted-foreground">
                                    {(c.content?.rendered || "").replace(/<[^>]+>/g, "").trim()}
                                  </p>
                                </div>
                                <div className="flex gap-1.5">
                                  <button type="button" onClick={() => moderate(c, "approved")} className="rounded-lg border border-border/50 px-2 py-1 hover:bg-secondary">
                                    Approve
                                  </button>
                                  <button type="button" onClick={() => moderate(c, "spam")} className="rounded-lg border border-destructive/40 px-2 py-1 text-destructive hover:bg-destructive/10">
                                    Spam
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="mt-3 flex flex-wrap gap-2">
                  <span className="rounded-full border border-border/50 bg-secondary/45 px-2.5 py-1 text-[10px] font-bold text-muted-foreground">
                    {selectedStatus.currentUser ? `VERIFIED · ${selectedStatus.currentUser.name || selectedStatus.currentUser.username || "WordPress user"}` : selectedCred ? "AUTH NOT YET VERIFIED" : "PUBLIC CHECKS ONLY"}
                  </span>
                  {selectedStatus.lastChecked && (
                    <span className="rounded-full border border-border/50 bg-secondary/45 px-2.5 py-1 text-[10px] font-semibold text-muted-foreground">
                      checked {new Date(selectedStatus.lastChecked).toLocaleString()}
                    </span>
                  )}
                </div>

                {/* Score row */}
                <div className="grid grid-cols-3 gap-2 mt-4">
                  <Score value={scores.health} label="Health" />
                  <Score value={scores.seo} label="SEO" />
                  <Score value={scores.security} label="Security" />
                </div>
              </div>

              {/* Auth modal */}
              {showAuth && (
                <div
                  className="fixed inset-0 z-50 bg-black/50 backdrop-blur flex items-center justify-center p-4"
                  onClick={() => setShowAuth(false)}
                >
                  <div
                    className="bg-card rounded-2xl border border-border max-w-md w-full p-5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <h3 className="text-lg font-bold mb-1 flex items-center gap-2">
                      <Key size={16} /> WordPress Application Password
                    </h3>
                    <p className="text-xs text-muted-foreground mb-4">
                      Generate one in your WP admin → Users → Profile → Application Passwords.
                      Stored locally in your browser only.
                    </p>
                    <div className="space-y-3">
                      <div>
                        <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                          Username
                        </label>
                        <input
                          value={authForm.username}
                          onChange={(e) => setAuthForm((f) => ({ ...f, username: e.target.value }))}
                          className="w-full mt-1 px-3 py-2 rounded-lg bg-secondary border border-border/30 text-sm outline-none focus:border-primary/50"
                          placeholder="admin"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                          Application Password
                        </label>
                        <div className="flex gap-1.5 mt-1">
                          <input
                            type={revealPwd ? "text" : "password"}
                            value={authForm.appPassword}
                            onChange={(e) =>
                              setAuthForm((f) => ({ ...f, appPassword: e.target.value }))
                            }
                            className="flex-1 px-3 py-2 rounded-lg bg-secondary border border-border/30 text-sm font-mono outline-none focus:border-primary/50"
                            placeholder="xxxx xxxx xxxx xxxx"
                          />
                          <button
                            onClick={() => setRevealPwd((r) => !r)}
                            className="px-2.5 rounded-lg bg-secondary border border-border/30"
                          >
                            {revealPwd ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="flex justify-end gap-2 mt-5">
                      <button
                        onClick={() => setShowAuth(false)}
                        className="px-4 py-2 rounded-lg bg-secondary text-sm font-semibold"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={saveAuth}
                        className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold inline-flex items-center gap-2"
                      >
                        <Save size={14} /> Save & Test
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Tabs */}
              <div className="flex items-center gap-1 border-b border-border/30 overflow-x-auto">
                {(
                  [
                    ["overview", "Overview", Activity],
                    ["health", "Health", Gauge],
                    ["plugins", "Plugins", Puzzle],
                    ["themes", "Themes", Palette],
                    ["security", "Security", Shield],
                    ["seo", "SEO", Search],
                    ["content", "Content", FileText],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    onClick={() => setTab(id as Tab)}
                    className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                      tab === id
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Icon size={13} /> {label}
                    {id === "plugins" && pluginUpdates.length > 0 && (
                      <span className="ml-1 text-[9px] font-bold bg-amber-500/20 text-amber-600 px-1.5 py-0.5 rounded-full">
                        {pluginUpdates.length}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              {/* ─── Tab content ─── */}
              <div className="bg-card border border-border/30 rounded-2xl p-5">
                {tab === "overview" && <OverviewTab status={selectedStatus} />}
                {tab === "health" && <HealthTab status={selectedStatus} />}
                {tab === "plugins" && (
                  <PluginsTab
                    status={selectedStatus}
                    hasAuth={!!selectedCred}
                    onToggle={togglePlugin}
                  />
                )}
                {tab === "themes" && <ThemesTab status={selectedStatus} hasAuth={!!selectedCred} />}
                {tab === "security" && <SecurityTab status={selectedStatus} />}
                {tab === "seo" && <SeoTab status={selectedStatus} />}
                {tab === "content" && (
                  <ContentTab status={selectedStatus} hasAuth={!!selectedCred} />
                )}
              </div>
            </>
          )}
        </main>
      </div>
      <ConfirmDialog {...confirmDialog.dialogProps} />
    </div>
  );
}

// ─── Tab components ──────────────────────────────────────────────────────────

function OverviewTab({ status }: { status: SiteStatus }) {
  const h = status.health;
  const s = status.seo;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat
          label="Reachable"
          value={h?.reachable ? "Yes" : "No"}
          ok={!!h?.reachable}
          icon={Server}
        />
        <Stat
          label="Protocol"
          value={h?.protocol?.toUpperCase() || "-"}
          ok={h?.protocol === "https"}
          icon={Lock}
        />
        <Stat
          label="Response"
          value={h?.responseMs ? `${h.responseMs} ms` : "-"}
          ok={h?.responseMs ? h.responseMs < 1500 : null}
          icon={Clock}
        />
        <Stat
          label="WordPress"
          value={h?.isWordPress ? `v${h?.wpVersion || "?"}` : "Not detected"}
          ok={!!h?.isWordPress}
          icon={Globe}
        />
      </div>
      {status.counts && (
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Posts" value={status.counts.posts} icon={FileText} />
          <Stat label="Pages" value={status.counts.pages} icon={FileText} />
          <Stat label="Comments" value={status.counts.comments} icon={Users} />
        </div>
      )}
      {status.probe && (
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 text-xs">
          {[
            ["WordPress version", status.probe.wpVersion ?? "Hidden by site"],
            ["PHP", status.probe.phpVersion ?? "Hidden by server"],
            ["Web server", status.probe.server ?? "—"],
            ["Page cache", status.probe.cache ?? "No cache header"],
            ["http → https", status.probe.httpsRedirect == null ? "—" : status.probe.httpsRedirect ? "Redirects" : "No redirect"],
            ["HSTS", status.probe.hsts ? "On" : "Off"],
            ["Indexing", status.probe.noindex ? "noindex!" : "Allowed"],
            ["Sitemap", status.probe.sitemapUrl ? "Found" : "Missing"],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-border/40 bg-secondary/30 px-3 py-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{k}</div>
              <div className="truncate font-semibold" title={String(v)}>{v}</div>
            </div>
          ))}
        </div>
      )}
      <div className="text-[11px] text-muted-foreground">
        {status.lastChecked && <>Last checked: {new Date(status.lastChecked).toLocaleString()}</>}
      </div>
    </div>
  );
}

function HealthTab({ status }: { status: SiteStatus }) {
  const h = status.health;
  if (!h) return <Empty msg="Run health check to see results" />;
  return (
    <div className="space-y-3">
      <Row
        label="Site reachable"
        pill={<StatusPill ok={h.reachable} label={h.reachable ? "Online" : "Offline"} />}
      />
      <Row label="HTTP Status" value={h.status?.toString() || "—"} />
      <Row label="Response time" value={h.responseMs ? `${h.responseMs} ms` : "—"} />
      <Row
        label="HTTPS"
        pill={<StatusPill ok={h.protocol === "https"} label={h.protocol.toUpperCase()} />}
      />
      <Row
        label="WordPress detected"
        pill={<StatusPill ok={h.isWordPress} label={h.isWordPress ? "Yes" : "No"} />}
      />
      {h.siteName && <Row label="Site name" value={h.siteName} />}
      {h.siteDescription && <Row label="Tagline" value={h.siteDescription} />}
      {h.error && (
        <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700">
          ⚠️ {h.error}
        </div>
      )}
      {status.siteHealth && status.siteHealth.length > 0 && (
        <div className="pt-3">
          <div className="mb-2 text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted-foreground">
            WordPress core Site Health tests
          </div>
          <div className="space-y-2">
            {status.siteHealth.map((test) => (
              <div key={test.key} className="rounded-xl border border-border/35 bg-secondary/20 p-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-bold text-foreground">{test.label}</span>
                  <span className={`rounded-full px-2 py-1 text-[9px] font-black uppercase tracking-wide ${
                    test.status === "good"
                      ? "bg-emerald-500/10 text-emerald-500"
                      : test.status === "critical"
                        ? "bg-red-500/10 text-red-500"
                        : "bg-amber-500/10 text-amber-500"
                  }`}>
                    {test.status}
                  </span>
                </div>
                {test.description && (
                  <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">
                    {test.description}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function PluginsTab({
  status,
  hasAuth,
  onToggle,
}: {
  status: SiteStatus;
  hasAuth: boolean;
  onToggle: (p: WpPlugin) => void;
}) {
  if (!hasAuth)
    return <AuthRequired msg="Connect with an Application Password to manage plugins" />;
  if (!status.plugins) return <Empty msg="Run all checks to load plugins" />;
  const updates = status.plugins.filter((p) => p.update && p.update !== "none");
  const unlisted = status.plugins.filter((p) => p.update_state === "unknown").length;
  const checked = status.plugins.some((p) => p.update_state);
  return (
    <div className="space-y-4">
      <p className="text-[11px] text-muted-foreground">
        {checked
          ? `Versions compared with WordPress.org. ${unlisted ? `${unlisted} plugin${unlisted > 1 ? "s are" : " is"} not listed there (premium or custom) — check those in wp-admin.` : "Every plugin is listed there."}`
          : "Run all checks to compare plugin versions with WordPress.org."}
        {" "}WordPress does not allow updating plugins through its remote API, so updates open in wp-admin.
      </p>
      {updates.length > 0 && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20">
          <div className="flex items-center gap-2 text-amber-700 font-bold text-sm">
            <AlertTriangle size={14} /> {updates.length} plugin update
            {updates.length > 1 ? "s" : ""} available
          </div>
        </div>
      )}
      <div className="space-y-1.5">
        {status.plugins.map((p) => (
          <div
            key={p.plugin}
            className="flex items-center justify-between gap-3 p-3 rounded-xl bg-secondary/30 border border-border/20 hover:border-border/40 transition"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-sm">{p.name}</span>
                <span className="text-[10px] text-muted-foreground font-mono">v{p.version}</span>
                {p.update === "available" && (
                  <span className="text-[10px] font-bold text-amber-600 bg-amber-500/10 px-1.5 py-0.5 rounded">
                    Update to {p.latest_version}
                  </span>
                )}
                {p.update_state === "none" && (
                  <span className="text-[10px] font-semibold text-emerald-600">Up to date</span>
                )}
                {p.update_state === "unknown" && (
                  <span className="text-[10px] text-muted-foreground">Not on WordPress.org</span>
                )}
              </div>
              {p.author && (
                <div className="text-[11px] text-muted-foreground mt-0.5">by {p.author}</div>
              )}
            </div>
            <button
              onClick={() => onToggle(p)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold ${
                p.status === "active"
                  ? "bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20"
                  : "bg-secondary text-muted-foreground hover:bg-muted"
              }`}
            >
              {p.status === "active" ? "Active" : "Inactive"}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function ThemesTab({ status, hasAuth }: { status: SiteStatus; hasAuth: boolean }) {
  if (!hasAuth) return <AuthRequired msg="Connect with an Application Password to view themes" />;
  if (!status.themes) return <Empty msg="Run all checks to load themes" />;
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {status.themes.map((t) => (
        <div key={t.stylesheet} className="p-3 rounded-xl bg-secondary/30 border border-border/20">
          <div className="flex items-start justify-between">
            <div>
              <div className="font-semibold text-sm">{t.name?.rendered || t.stylesheet}</div>
              <div className="text-[11px] text-muted-foreground font-mono">v{t.version || "?"}</div>
            </div>
            {t.status === "active" && (
              <span className="text-[10px] font-bold text-emerald-600 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                ACTIVE
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function SecurityTab({ status }: { status: SiteStatus }) {
  const h = status.health;
  const pluginsKnown = Array.isArray(status.plugins);
  const updates = pluginsKnown ? status.plugins!.filter((p) => p.update && p.update !== "none").length : null;
  const inactive = pluginsKnown ? status.plugins!.filter((p) => p.status === "inactive").length : null;
  const criticalHealth = status.siteHealth?.filter((test) => test.status === "critical").length ?? null;
  return (
    <div className="space-y-3">
      <Row
        label="HTTPS enabled"
        pill={
          <StatusPill
            ok={h?.protocol === "https"}
            label={h?.protocol === "https" ? "Secure" : "Insecure"}
          />
        }
      />
      <Row
        label="WordPress reachable via REST"
        pill={
          <StatusPill
            ok={h?.isWordPress}
            label={h?.isWordPress ? "Detected" : "Hidden / Unknown"}
          />
        }
      />
      <Row
        label="Plugins needing update"
        pill={<StatusPill ok={updates === null ? null : updates === 0} label={updates === null ? "Unknown" : String(updates)} />}
      />
      <Row
        label="Inactive plugins (attack surface)"
        pill={
          <StatusPill
            ok={inactive === null ? null : inactive < 3}
            label={inactive === null ? "Unknown" : String(inactive)}
          />
        }
      />
      <div className="p-3 rounded-xl bg-secondary/30 border border-border/20 text-xs text-muted-foreground space-y-1">
        <div className="font-bold text-foreground mb-1">Recommendations</div>
        {h?.protocol !== "https" && (
          <div>• Force HTTPS via your host or a plugin like Really Simple SSL</div>
        )}
        {updates !== null && updates > 0 && (
          <div>
            • Review and update {updates} outdated plugin{updates > 1 ? "s" : ""} after backup/staging validation
          </div>
        )}
        {inactive !== null && inactive >= 3 && <div>• Review and remove unused inactive plugins</div>}
        {criticalHealth !== null && criticalHealth > 0 && <div>• Resolve {criticalHealth} critical WordPress Site Health test{criticalHealth > 1 ? "s" : ""}</div>}
        {!status.currentUser && <div>• Authenticate before treating plugin, theme, user or core-health state as known</div>}
        <div>• Use revocable WordPress Application Passwords for remote REST access</div>
      </div>
    </div>
  );
}

function SeoTab({ status }: { status: SiteStatus }) {
  const s = status.seo;
  if (!s) return <Empty msg="Run all checks to see SEO data" />;
  return (
    <div className="space-y-3">
      <Row
        label="Sitemap"
        pill={<StatusPill ok={s.hasSitemap} label={s.hasSitemap ? "Found" : "Missing"} />}
        value={s.sitemapUrl}
      />
      <Row
        label="robots.txt"
        pill={<StatusPill ok={s.hasRobots} label={s.hasRobots ? "Found" : "Missing"} />}
      />
      <Row
        label="robots allows indexing"
        pill={
          <StatusPill
            ok={s.robotsAllowsAll}
            label={s.robotsAllowsAll === null ? "—" : s.robotsAllowsAll ? "Yes" : "Blocked"}
          />
        }
      />
      <Row label="Title" value={s.title || "—"} />
      <Row label="Meta description" value={s.description || "—"} />
      <Row label="Open Graph title" value={s.ogTitle || "—"} />
      <Row label="OG image" value={s.ogImage || "—"} />
      <Row label="Canonical URL" value={s.canonical || "—"} />
      {s.errors.length > 0 && (
        <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 space-y-1">
          {s.errors.map((e, i) => (
            <div key={i}>⚠️ {e}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function ContentTab({ status, hasAuth }: { status: SiteStatus; hasAuth: boolean }) {
  if (!hasAuth)
    return <AuthRequired msg="Connect with an Application Password to load content stats" />;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Posts" value={status.counts?.posts ?? "—"} icon={FileText} />
        <Stat label="Pages" value={status.counts?.pages ?? "—"} icon={FileText} />
        <Stat label="Comments" value={status.counts?.comments ?? "—"} icon={Users} />
      </div>
      {status.users && (
        <div>
          <div className="text-xs font-bold mb-2">Users ({status.users.length})</div>
          <div className="space-y-1.5">
            {status.users.map((u: any) => (
              <div
                key={u.id}
                className="flex items-center justify-between p-2.5 rounded-lg bg-secondary/30 border border-border/20"
              >
                <div>
                  <div className="text-sm font-semibold">{u.name}</div>
                  <div className="text-[10px] text-muted-foreground">{u.slug}</div>
                </div>
                <div className="flex gap-1">
                  {(u.roles || []).map((r: string) => (
                    <span
                      key={r}
                      className="text-[10px] font-bold bg-primary/10 text-primary px-1.5 py-0.5 rounded"
                    >
                      {r}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Small UI primitives ────────────────────────────────────────────────────

function Stat({
  label,
  value,
  ok,
  icon: Icon,
}: {
  label: string;
  value: any;
  ok?: boolean | null;
  icon?: any;
}) {
  return (
    <div className="p-3 rounded-xl bg-secondary/30 border border-border/20">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground font-bold">
        {Icon && <Icon size={11} />} {label}
      </div>
      <div
        className={`text-lg font-bold mt-1 ${ok === true ? "text-emerald-500" : ok === false ? "text-red-500" : "text-foreground"}`}
      >
        {value}
      </div>
    </div>
  );
}

function Row({ label, value, pill }: { label: string; value?: string; pill?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-b border-border/20 last:border-0">
      <div className="text-xs text-muted-foreground font-medium">{label}</div>
      <div className="text-xs text-foreground text-right truncate max-w-[60%]">{pill || value}</div>
    </div>
  );
}

function Empty({ msg }: { msg: string }) {
  return <div className="text-center py-10 text-sm text-muted-foreground">{msg}</div>;
}

function AuthRequired({ msg }: { msg: string }) {
  return (
    <div className="text-center py-10">
      <Lock size={32} className="mx-auto text-muted-foreground mb-3" />
      <div className="text-sm font-semibold">{msg}</div>
      <div className="text-xs text-muted-foreground mt-1">
        Click "Connect with App Password" above
      </div>
    </div>
  );
}
