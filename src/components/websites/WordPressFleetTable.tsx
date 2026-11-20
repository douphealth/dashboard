import { useMemo, useState } from "react";
import { ExternalLink, Loader2, RefreshCw, Search } from "lucide-react";
import { fleetCounts, filterFleet, sortFleet, type FleetFilter, type FleetRow, type FleetSort } from "@/lib/wpFleet";

const FILTERS: { id: FleetFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "attention", label: "Needs attention" },
  { id: "offline", label: "Offline" },
  { id: "updates", label: "Plugin updates" },
  { id: "core", label: "WordPress behind" },
  { id: "seo", label: "SEO blockers" },
  { id: "unconnected", label: "No app password" },
];

const STATE: Record<FleetRow["state"], { label: string; cls: string }> = {
  offline: { label: "Offline", cls: "bg-destructive/15 text-destructive" },
  attention: { label: "Attention", cls: "bg-warning/15 text-warning" },
  unchecked: { label: "Not checked", cls: "bg-muted text-muted-foreground" },
  ok: { label: "Healthy", cls: "bg-success/15 text-success" },
};

const ago = (iso: string | null) => {
  if (!iso) return "—";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};
const num = (v: number | null, empty = "—") => (v == null ? empty : String(v));

export default function WordPressFleetTable({
  rows,
  latestCore,
  loadingIds,
  onOpen,
  onCheck,
}: {
  rows: FleetRow[];
  latestCore: string | null;
  loadingIds: Set<string>;
  onOpen: (id: string) => void;
  onCheck: (id: string) => void;
}) {
  const [filter, setFilter] = useState<FleetFilter>("all");
  const [sort, setSort] = useState<FleetSort>("attention");
  const [q, setQ] = useState("");
  const counts = useMemo(() => fleetCounts(rows), [rows]);
  const view = useMemo(() => sortFleet(filterFleet(rows, filter, q), sort), [rows, filter, q, sort]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs">
          <Search size={13} className="text-muted-foreground" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a site" aria-label="Find a site" className="w-full bg-transparent outline-none" />
        </label>
        <select value={sort} onChange={(e) => setSort(e.target.value as FleetSort)} aria-label="Sort sites" className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs">
          <option value="attention">Most urgent first</option>
          <option value="name">Name</option>
          <option value="speed">Slowest first</option>
          <option value="lastPost">Oldest last post first</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter sites">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${filter === f.id ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}
          >
            {f.label} <span className="tabular-nums opacity-70">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      {/* Phone: compact cards */}
      <div className="grid gap-2 md:hidden">
        {view.map((r) => (
          <div key={r.id} className="rounded-xl border border-border/50 bg-card p-3">
            <div className="flex items-start justify-between gap-2">
              <button type="button" onClick={() => onOpen(r.id)} className="min-w-0 text-left">
                <div className="truncate text-sm font-bold">{r.name}</div>
                <div className="truncate font-mono text-[10px] text-muted-foreground">{r.url.replace(/^https?:\/\//, "")}</div>
              </button>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${STATE[r.state].cls}`}>{STATE[r.state].label}</span>
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1.5 text-center text-[10px]">
              <Cell label="WP" value={r.wpVersion ?? "hidden"} />
              <Cell label="Updates" value={num(r.pluginUpdates, r.connected ? "?" : "—")} warn={(r.pluginUpdates ?? 0) > 0} />
              <Cell label="Comments" value={num(r.pendingComments)} />
              <Cell label="Speed" value={r.responseMs ? `${(r.responseMs / 1000).toFixed(1)}s` : "—"} warn={(r.responseMs ?? 0) > 2500} />
            </div>
            {r.items.length > 0 && <p className="mt-2 line-clamp-2 text-[11px] text-muted-foreground">{r.items.map((i) => i.text).join(" · ")}</p>}
            <div className="mt-2 flex items-center justify-between text-[10px] text-muted-foreground">
              <span>Checked {ago(r.lastChecked)}</span>
              <button type="button" onClick={() => onCheck(r.id)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 font-semibold text-foreground">
                {loadingIds.has(r.id) ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} Check
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Tablet/desktop: dense table */}
      <div className="hidden overflow-x-auto rounded-xl border border-border/50 md:block">
        <table className="w-full min-w-[980px] text-xs [&_td]:whitespace-nowrap [&_td]:pr-3 [&_th]:whitespace-nowrap [&_th]:pr-3">
          <thead className="bg-muted/30 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="px-3 py-2">Site</th>
              <th>Status</th>
              <th title={latestCore ? `Latest release ${latestCore}` : undefined}>WordPress{latestCore ? ` (latest ${latestCore})` : ""}</th>
              <th>PHP</th>
              <th>Plugin updates</th>
              <th title="Waiting for moderation">Comments</th>
              <th>Drafts</th>
              <th>Last post</th>
              <th>Speed</th>
              <th>Top issue</th>
              <th className="pr-3 text-right">Checked</th>
            </tr>
          </thead>
          <tbody>
            {view.map((r) => (
              <tr key={r.id} className="border-t border-border/50 align-top hover:bg-muted/20">
                <td className="px-3 py-2">
                  <button type="button" onClick={() => onOpen(r.id)} className="block max-w-[200px] truncate text-left font-semibold hover:text-primary">{r.name}</button>
                  <a href={r.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-[200px] items-center gap-1 truncate font-mono text-[10px] text-muted-foreground hover:text-primary">
                    {r.url.replace(/^https?:\/\//, "")} <ExternalLink size={9} />
                  </a>
                </td>
                <td className="py-2"><span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${STATE[r.state].cls}`}>{STATE[r.state].label}</span></td>
                <td className="py-2 tabular-nums">{r.wpVersion ?? <span className="text-muted-foreground" title="The site hides its version">hidden</span>}</td>
                <td className="py-2 tabular-nums">{r.php ?? <span className="text-muted-foreground">hidden</span>}</td>
                <td className="py-2 tabular-nums">
                  {r.pluginUpdates == null ? (
                    <span className="text-muted-foreground">{r.connected ? "run check" : "needs password"}</span>
                  ) : (
                    <span className={r.pluginUpdates ? "font-bold text-warning" : "text-success"}>
                      {r.pluginUpdates}
                      {r.unknownPlugins ? <span className="font-normal text-muted-foreground"> · {r.unknownPlugins} unlisted</span> : null}
                    </span>
                  )}
                </td>
                <td className="py-2 tabular-nums">{num(r.pendingComments)}</td>
                <td className="py-2 tabular-nums">{num(r.drafts)}</td>
                <td className="py-2 tabular-nums">{r.latestPost === undefined ? "—" : r.latestPost ? new Date(r.latestPost).toLocaleDateString() : "none"}</td>
                <td className={`py-2 tabular-nums ${(r.responseMs ?? 0) > 2500 ? "text-warning" : ""}`}>{r.responseMs ? `${(r.responseMs / 1000).toFixed(1)} s` : "—"}</td>
                <td className="min-w-[220px] max-w-[300px] py-2 text-[11px] text-muted-foreground !whitespace-normal">
                  {r.items[0]?.text ?? "—"}
                  {r.items.length > 1 && <span className="ml-1 font-semibold text-foreground">+{r.items.length - 1}</span>}
                </td>
                <td className="py-2 pr-3 text-right">
                  <button type="button" onClick={() => onCheck(r.id)} className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[10px] font-semibold" aria-label={`Check ${r.name}`}>
                    {loadingIds.has(r.id) ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
                    {ago(r.lastChecked)}
                  </button>
                </td>
              </tr>
            ))}
            {!view.length && (
              <tr><td colSpan={11} className="px-3 py-6 text-center text-muted-foreground">No sites match this filter.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {!view.length && <p className="text-center text-xs text-muted-foreground md:hidden">No sites match this filter.</p>}
    </div>
  );
}

function Cell({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-lg bg-muted/30 px-1 py-1.5">
      <div className={`truncate text-xs font-bold tabular-nums ${warn ? "text-warning" : ""}`}>{value}</div>
      <div className="text-muted-foreground">{label}</div>
    </div>
  );
}
