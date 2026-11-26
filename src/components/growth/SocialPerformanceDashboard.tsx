import { useCallback, useEffect, useMemo, useState } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CalendarClock, Copy, ExternalLink, Lock, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { getSocialPerformance } from "@/lib/growthData.functions";
import { RATE_MIN_REACH, audienceSeries, growth, pctChange, publerQueueSummary, sortTopPosts, sumPeriod, totalAudience, unifiedBrands, type PeriodValue, type PublerAccount, type SocialPerformance, type TopPostSort } from "@/lib/socialPerformance";
import { readOwnerPasscode } from "@/lib/ownerPasscode";
import OwnerUnlock from "@/components/OwnerUnlock";
import { Delta, Kpi, Segmented, Spark, chartTooltip, nf } from "./GrowthUI";

type Days = 7 | 28 | 90;
const NET_LABEL: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", youtube: "YouTube", threads: "Threads", pinterest: "Pinterest", twitter: "X", linkedin: "LinkedIn", google: "Google Business" };
const label = (n: string) => NET_LABEL[n] ?? NET_LABEL[n.split("_")[0]] ?? n;
/** A failed queue read is "unknown"; a capped list is a lower bound ("100+"). */
const queueText = (a: PublerAccount) => a.scheduled === null ? null : `${a.scheduled}${a.scheduledCapped ? "+" : ""}`;
/** Top posts rendered at once; the sort and filters still run over every account's selection. */
const POSTS_PAGE = 60;

export default function SocialPerformanceDashboard() {
  const load = useServerFn(getSocialPerformance);
  const [days, setDays] = useState<Days>(28);
  const [network, setNetwork] = useState("all");
  const [data, setData] = useState<SocialPerformance | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [view, setView] = useState<"brands" | "analytics" | "posts" | "accounts">("brands");
  const [postSort, setPostSort] = useState<TopPostSort>("engagement");
  const [postWs, setPostWs] = useState("all");
  const [postQ, setPostQ] = useState("");
  const [acctSort, setAcctSort] = useState<"workspace" | "reach" | "engagement" | "queue">("workspace");
  const [postLimit, setPostLimit] = useState(POSTS_PAGE);

  // `force` (the Refresh button) bypasses the server's short cache; period changes stay cached.
  const run = useCallback(async (force = false) => {
    if (!readOwnerPasscode()) { setUnlocked(false); return; }
    setUnlocked(true); setBusy(true); setErr(null);
    try { setData(await load({ data: force ? { days, force: true } : { days } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, [days, load]);
  useEffect(() => { void run(); }, [run]);

  const brands = useMemo(() => (data?.brands ?? []).map((b) => ({ ...b, channels: b.channels.filter((c) => network === "all" || c.network === network) })), [data, network]);
  const networks = useMemo(() => [...new Set((data?.brands ?? []).flatMap((b) => b.channels.map((c) => c.network)))], [data]);
  const tot = totalAudience(brands);
  const series = useMemo(() => audienceSeries(brands), [brands]);
  const channelCount = brands.reduce((s, b) => s + b.channels.length, 0);
  const pub = data?.publerAccounts ?? [];
  const all = useMemo(() => (data ? unifiedBrands(data) : []), [data]);
  // Unknown queues (Publer errors) are never summed as 0: "—" when none is known, "N+" when some are.
  const queue = publerQueueSummary(pub);
  const ins = data?.publerInsights ?? [];
  const pReach = sumPeriod(ins.map((i) => i.reach));
  const pEng = sumPeriod(ins.map((i) => i.engagement));
  const pViews = sumPeriod(ins.map((i) => i.videoViews));
  const pClicks = sumPeriod(ins.map((i) => i.linkClicks));
  // Publer insights are per workspace, so this KPI row ignores the network filter; say so on every card.
  const allNets = network === "all" ? "" : "all networks · ";
  const rate = (e: PeriodValue, r: PeriodValue) => (e.current !== null && r.current ? (e.current / r.current) * 100 : null);
  const posts = useMemo(() => {
    const q = postQ.trim().toLowerCase();
    const list = (data?.topPosts ?? []).filter((p) => (postWs === "all" || p.workspace === postWs) && (network === "all" || p.provider === network || p.provider.startsWith(network)) && (!q || `${p.text} ${p.accountName}`.toLowerCase().includes(q)));
    return sortTopPosts(list, postSort);
  }, [data, postSort, postWs, postQ, network]);
  useEffect(() => setPostLimit(POSTS_PAGE), [data, postSort, postWs, postQ, network]);
  const workspaces = useMemo(() => [...new Set(pub.map((a) => a.workspace))].sort((a, b) => a.localeCompare(b)), [pub]);
  const accounts = useMemo(() => {
    const k = (a: (typeof pub)[number]) => acctSort === "reach" ? a.stats?.reach ?? -1 : acctSort === "engagement" ? a.stats?.engagement ?? -1 : a.scheduled ?? -1;
    return [...pub].sort((a, b) => acctSort === "workspace" ? a.workspace.localeCompare(b.workspace) || a.provider.localeCompare(b.provider) : k(b) - k(a));
  }, [pub, acctSort]);
  const copy = (url: string) => void navigator.clipboard.writeText(url).then(() => toast.success("Link copied"), () => toast.error("Could not copy"));
  const igChannels = brands.flatMap((b) => b.channels).filter((c) => c.network === "instagram");
  const igReachFailed = igChannels.filter((c) => c.reachError).length;
  const igReach = igChannels.filter((c) => !c.reachError).reduce((s, c) => s + c.reach.reduce((x, p) => x + p.value, 0), 0);

  const header = (
    <div>
      <h2 className="text-lg font-bold tracking-tight">Social performance</h2>
      <p className="text-xs text-muted-foreground">Follower growth from Metricool; reach, engagement, top posts and post queue from Publer.</p>
    </div>
  );
  if (!unlocked) return <section className="space-y-3">{header}<OwnerUnlock onUnlocked={() => void run()} /></section>;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {header}
        <div className="flex flex-wrap items-center gap-2">
          <Segmented value={view} onChange={setView} options={[{ value: "brands", label: `Brands (${all.length})` }, { value: "analytics", label: "Growth" }, { value: "posts", label: `Top posts (${data?.topPosts?.length ?? 0})` }, { value: "accounts", label: `Accounts (${pub.length})` }]} />
          <Segmented value={days} onChange={setDays} options={[{ value: 7, label: "7d" }, { value: 28, label: "28d" }, { value: 90, label: "90d" }]} />
          <select className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs" value={network} onChange={(e) => setNetwork(e.target.value)} aria-label="Network">
            <option value="all">All networks</option>
            {networks.map((n) => <option key={n} value={n}>{label(n)}</option>)}
          </select>
          <button type="button" className="btn-secondary" onClick={() => void run(true)} disabled={busy}><RefreshCw size={14} className={busy ? "animate-spin" : ""} />Refresh</button>
        </div>
      </div>

      {(err || data?.errors.length) ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" />{err ?? data?.errors.join(" · ")}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Total followers" value={nf.format(tot.latest)} hint={`${channelCount} tracked channels`} delta={tot.measured ? <span className={`text-xs font-semibold tabular-nums ${tot.change >= 0 ? "text-success" : "text-destructive"}`}>{tot.change >= 0 ? "+" : ""}{nf.format(tot.change)}</span> : <span className="text-xs text-muted-foreground">Change not measured</span>} />
        <Kpi label="Instagram reach" value={igChannels.length && igReachFailed === igChannels.length ? "—" : nf.format(igReach)} accent="info" hint={igReachFailed ? `${igReachFailed} of ${igChannels.length} Instagram channels unavailable` : `sum over ${days} days`} />
        <Kpi label="Posts queued" value={queue.queued === null ? "—" : `${queue.queued}${queue.lowerBound ? "+" : ""}`} accent="success" hint={queue.unknown ? `queue unknown for ${queue.unknown} of ${pub.length} accounts (Publer error)` : "scheduled in Publer"} />
        <Kpi label="Accounts with empty queue" value={queue.empty === null ? "—" : String(queue.empty)} accent="warning" hint={queue.empty === null ? "no Publer account's queue could be read" : `of ${queue.known} Publer accounts with a known queue`} />
      </div>

      {ins.length > 0 && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Kpi label="Post reach" value={pReach.current === null ? "—" : nf.format(pReach.current)} accent="info" hint={`Publer · ${allNets}${days} days vs previous ${days}`} delta={<Delta pct={pctChange(pReach)} />} />
          <Kpi label="Engagements" value={pEng.current === null ? "—" : nf.format(pEng.current)} accent="success" hint={`${allNets}reactions, comments, shares, clicks`} delta={<Delta pct={pctChange(pEng)} />} />
          <Kpi label="Engagement rate" value={rate(pEng, pReach) === null ? "—" : `${rate(pEng, pReach)!.toFixed(2)}%`} hint={`${allNets}engagements per 100 people reached`} delta={<Delta pct={pReach.previous && pEng.previous !== null && rate(pEng, pReach) !== null ? ((rate(pEng, pReach)! - (pEng.previous / pReach.previous) * 100) / ((pEng.previous / pReach.previous) * 100 || 1)) * 100 : null} />} />
          <Kpi label="Video views" value={pViews.current === null ? "—" : nf.format(pViews.current)} hint={`${allNets}3-second plays`} delta={<Delta pct={pctChange(pViews)} />} />
          <Kpi label="Link clicks" value={pClicks.current === null ? "—" : nf.format(pClicks.current)} accent="warning" hint={`${allNets}clicks to your sites`} delta={<Delta pct={pctChange(pClicks)} />} />
        </div>
      )}

      {view === "brands" ? (
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {all.map((u) => {
            const chans = u.brand?.channels ?? [];
            const fol = chans.reduce((s, c) => s + (growth(c.followers).latest ?? 0), 0);
            const bq = publerQueueSummary(u.accounts);
            const locked = u.accounts.filter((a) => a.locked).length;
            const nets = [...new Set([...chans.map((c) => c.network), ...u.accounts.map((a) => a.provider)])];
            return (
              <div key={u.key} className="card-glass space-y-3 p-4">
                <div className="flex items-center gap-2">
                  {u.brand?.picture ?? u.accounts[0]?.picture ? <img src={(u.brand?.picture ?? u.accounts[0]?.picture)!} alt="" className="h-9 w-9 rounded-full object-cover" /> : <div className="h-9 w-9 rounded-full bg-muted" />}
                  <div className="min-w-0 flex-1"><div className="truncate text-sm font-bold">{u.label}</div>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      <span className={`rounded px-1.5 text-[10px] ${u.brand ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"}`}>{u.brand ? "Metricool" : "No Metricool"}</span>
                      <span className={`rounded px-1.5 text-[10px] ${u.accounts.length ? "bg-info/15 text-info" : "bg-muted text-muted-foreground"}`}>{u.accounts.length ? `Publer · ${u.accounts.length}` : "No Publer"}</span>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-muted/30 p-2"><div className="text-sm font-bold tabular-nums">{u.brand ? nf.format(fol) : "—"}</div><div className="text-[10px] text-muted-foreground">followers</div></div>
                  <div className="rounded-lg bg-muted/30 p-2"><div className="text-sm font-bold tabular-nums text-success">{bq.queued === null ? "—" : `${bq.queued}${bq.lowerBound ? "+" : ""}`}</div><div className="text-[10px] text-muted-foreground">{bq.unknown ? `queued · ${bq.unknown} unknown` : "queued"}</div></div>
                  <div className="rounded-lg bg-muted/30 p-2"><div className={`text-sm font-bold tabular-nums ${bq.empty ? "text-warning" : ""}`}>{bq.empty === null ? "—" : bq.empty}</div><div className="text-[10px] text-muted-foreground">empty queues</div></div>
                </div>
                {(() => {
                  // Insights are attached by normalized workspace name; a brand may span several workspaces.
                  if (!u.insights.length) return null;
                  const wi = { reach: sumPeriod(u.insights.map((i) => i.reach)), engagement: sumPeriod(u.insights.map((i) => i.engagement)) };
                  if (wi.reach.current === null) return null;
                  return (
                    <div className="grid grid-cols-2 gap-2 text-center">
                      <div className="rounded-lg bg-muted/30 p-2"><div className="flex items-center justify-center gap-1 text-sm font-bold tabular-nums">{nf.format(wi.reach.current)}<Delta pct={pctChange(wi.reach)} /></div><div className="text-[10px] text-muted-foreground">reach · {days}d</div></div>
                      <div className="rounded-lg bg-muted/30 p-2"><div className="flex items-center justify-center gap-1 text-sm font-bold tabular-nums">{wi.engagement.current === null ? "—" : nf.format(wi.engagement.current)}<Delta pct={pctChange(wi.engagement)} /></div><div className="text-[10px] text-muted-foreground">engagements</div></div>
                    </div>
                  );
                })()}
                <div className="flex flex-wrap gap-1">{nets.map((n) => <span key={n} className="rounded-full border border-border px-2 py-0.5 text-[10px]">{label(n)}</span>)}</div>
                {locked > 0 && <div className="text-[11px] text-destructive">{locked} Publer account{locked > 1 ? "s need" : " needs"} reconnecting</div>}
                {!u.brand && <div className="text-[11px] text-muted-foreground">Add this brand in Metricool to see follower growth.</div>}
              </div>
            );
          })}
          {!all.length && <div className="text-xs text-muted-foreground">{busy ? "Loading…" : "No brands found."}</div>}
        </div>
      ) : view === "analytics" ? (
        <>
          <div className="card-glass p-4">
            <div className="mb-2 text-xs font-semibold">Combined audience · daily</div>
            <div className="h-56">
              <ResponsiveContainer>
                <AreaChart data={series} margin={{ left: -10, right: 6, top: 6 }}>
                  <defs><linearGradient id="sA" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.45} /><stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} /></linearGradient></defs>
                  <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={(d: string) => d.slice(5)} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} minTickGap={24} />
                  <YAxis domain={["dataMin", "dataMax"]} width={56} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v: number) => Math.round(v).toLocaleString()} />
                  <Tooltip {...chartTooltip} />
                  <Area type="monotone" dataKey="value" name="Followers" stroke="hsl(var(--primary))" fill="url(#sA)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {brands.filter((b) => b.channels.length).map((b) => (
              <div key={b.id} className="card-glass p-4">
                <div className="mb-3 flex items-center gap-2">
                  {b.picture ? <img src={b.picture} alt="" className="h-8 w-8 rounded-full object-cover" /> : <div className="h-8 w-8 rounded-full bg-muted" />}
                  <div className="min-w-0"><div className="truncate text-sm font-bold">{b.label}</div>{b.url && <a href={b.url} target="_blank" rel="noreferrer" className="truncate text-[11px] text-muted-foreground hover:text-primary">{b.url.replace(/^https?:\/\//, "")}</a>}</div>
                </div>
                <div className="space-y-2">
                  {b.channels.map((c) => {
                    const g = growth(c.followers);
                    return (
                      <div key={c.network} className="grid grid-cols-[92px_1fr_auto] items-center gap-3 rounded-lg bg-muted/30 px-2.5 py-1.5">
                        <div className="min-w-0"><div className="text-xs font-semibold">{label(c.network)}</div><div className="truncate text-[10px] text-muted-foreground" title={c.reachError ?? undefined}>{c.error ?? c.handle ?? ""}{c.reachError ? " · reach unavailable" : ""}</div></div>
                        <Spark values={c.followers.map((p) => p.value)} className={g.change && g.change < 0 ? "text-destructive" : "text-primary"} />
                        <div className="text-right"><div className="text-sm font-bold tabular-nums">{g.latest === null ? "—" : nf.format(g.latest)}</div><Delta pct={g.pct} /></div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {!brands.length && <div className="text-xs text-muted-foreground">{busy ? "Loading…" : "No Metricool brands found."}</div>}
          </div>
        </>
      ) : view === "posts" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs">
              <Search size={13} className="text-muted-foreground" />
              <input value={postQ} onChange={(e) => setPostQ(e.target.value)} placeholder="Search post text or account" aria-label="Search posts" className="w-full bg-transparent outline-none" />
            </label>
            <select className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs" value={postWs} onChange={(e) => setPostWs(e.target.value)} aria-label="Workspace">
              <option value="all">All workspaces</option>
              {workspaces.map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
            <Segmented value={postSort} onChange={setPostSort} options={[{ value: "engagement", label: "Engagement" }, { value: "rate", label: "Best rate" }, { value: "reach", label: "Reach" }, { value: "views", label: "Views" }, { value: "newest", label: "Newest" }]} />
          </div>
          <p className="text-[11px] text-muted-foreground">Posts published in the last {days} days, measured by Publer (up to 3 pages per account). Per account: its 10 most engaged, 5 highest-reach, 5 most-viewed and 5 newest posts{postSort === "rate" ? `; Best rate ranks engagements per person reached for posts with at least ${RATE_MIN_REACH} reach` : ""}.</p>
          <div className="grid gap-2">
            {posts.slice(0, postLimit).map((p, i) => (
              <div key={p.id} className="card-glass flex flex-col gap-2 p-3 sm:flex-row sm:items-start">
                <div className="flex shrink-0 items-center gap-2 sm:w-8 sm:flex-col"><span className="text-xs font-black tabular-nums text-muted-foreground">#{i + 1}</span></div>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm">{p.text || <span className="text-muted-foreground">(no caption)</span>}</p>
                  <div className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                    <span className="font-semibold text-foreground">{p.accountName}</span><span>{label(p.provider)}</span><span>{p.workspace}</span>
                    {p.publishedAt && <span>{new Date(p.publishedAt).toLocaleDateString()}</span>}{p.type && <span>{p.type}</span>}
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-1.5 text-center text-[10px] sm:grid-cols-6">
                    {([["Engage", p.engagement], ["Reach", p.reach], ["Views", p.views], ["Likes", p.likes], ["Comments", p.comments], ["Shares", p.shares]] as const).map(([k, v]) => (
                      <div key={k} className="rounded-lg bg-muted/30 py-1"><div className="text-xs font-bold tabular-nums">{v === null ? "—" : nf.format(v)}</div><div className="text-muted-foreground">{k}</div></div>
                    ))}
                    {p.engagementRate != null && <div className="rounded-lg bg-muted/30 py-1"><div className="text-xs font-bold tabular-nums">{(p.engagementRate * 100).toFixed(1)}%</div><div className="text-muted-foreground">Rate</div></div>}
                  </div>
                </div>
                {p.link && (
                  <div className="flex shrink-0 gap-1.5">
                    <a href={p.link} target="_blank" rel="noopener noreferrer" className="btn-secondary !px-2 !py-1 text-[11px]"><ExternalLink size={12} />Open</a>
                    <button type="button" onClick={() => copy(p.link!)} className="btn-secondary !px-2 !py-1 text-[11px]" aria-label="Copy post link"><Copy size={12} />Copy</button>
                  </div>
                )}
              </div>
            ))}
            {!posts.length && <div className="text-xs text-muted-foreground">{busy ? "Loading…" : "No measured posts in this period."}</div>}
            {posts.length > postLimit && (
              <button type="button" className="btn-secondary justify-self-center text-xs" onClick={() => setPostLimit((n) => n + POSTS_PAGE)}>
                Show more ({nf.format(posts.length - postLimit)} of {nf.format(posts.length)} left)
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
        <div className="flex justify-end">
          <select className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs" value={acctSort} onChange={(e) => setAcctSort(e.target.value as typeof acctSort)} aria-label="Sort accounts">
            <option value="workspace">By workspace</option>
            <option value="reach">Highest reach</option>
            <option value="engagement">Most engagement</option>
            <option value="queue">Biggest queue</option>
          </select>
        </div>
        <div className="card-glass overflow-x-auto p-0">
          <table className="w-full min-w-[900px] text-xs">
            <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr><th className="px-4 py-2">Account</th><th>Network</th><th>Workspace</th><th title={`Published in the last ${days} days`}>Posts</th><th>Reach</th><th>Engage</th><th>Queue</th><th>Next post</th><th className="pr-4">Last synced</th></tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id} className="border-t border-border/60 hover:bg-muted/30">
                  <td className="px-4 py-2"><span className="flex items-center gap-2">
                    {a.picture ? <img src={a.picture} alt="" className="h-6 w-6 rounded-full object-cover" /> : <span className="h-6 w-6 rounded-full bg-muted" />}
                    <span className="font-semibold">{a.name}</span>{a.locked && <Lock size={11} className="text-destructive" aria-label="Locked" />}
                  </span></td>
                  <td>{label(a.provider)}</td>
                  <td className="text-muted-foreground">{a.workspace}</td>
                  <td className="tabular-nums">{a.stats ? a.stats.posts : "—"}</td>
                  <td className="tabular-nums" title={a.stats?.partial ? `Summed from the first ${a.stats.measuredPosts} of ${a.stats.posts} posts` : undefined}>{a.stats?.reach == null ? "—" : nf.format(a.stats.reach)}{a.stats?.partial && <span className="block text-[10px] text-muted-foreground">first {a.stats.measuredPosts} of {a.stats.posts} posts</span>}</td>
                  <td className="tabular-nums" title={a.stats?.partial ? `Summed from the first ${a.stats.measuredPosts} of ${a.stats.posts} posts` : undefined}>{a.stats?.engagement == null ? "—" : nf.format(a.stats.engagement)}</td>
                  <td>{queueText(a) === null ? <span className="text-muted-foreground" title="Publer's scheduled-posts call failed">unknown</span> : a.scheduled ? <span className="font-semibold text-success">{queueText(a)} queued</span> : a.scheduledCapped ? <span className="text-muted-foreground" title="Publer's list was capped at 100 posts">not in first 100</span> : <span className="text-warning">empty</span>}</td>
                  <td className="tabular-nums">{a.nextPost ? <span className="inline-flex items-center gap-1"><CalendarClock size={12} />{new Date(a.nextPost).toLocaleString()}</span> : "—"}</td>
                  <td className="pr-4 text-muted-foreground tabular-nums">{a.lastSync ? new Date(a.lastSync).toLocaleDateString() : "—"}</td>
                </tr>
              ))}
              {!pub.length && <tr><td colSpan={9} className="px-4 py-6 text-center text-muted-foreground">{busy ? "Loading…" : "No Publer accounts found."}</td></tr>}
            </tbody>
          </table>
        </div>
        </div>
      )}
    </section>
  );
}
