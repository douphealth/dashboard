import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useServerFn } from "@tanstack/react-start";
import { Download, RefreshCw } from "lucide-react";
import { getIndexEngineSite } from "@/lib/controlRoom.functions";
import type { UrlRow, UrlTable } from "@/lib/controlRoom/types";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { snapshotAge } from "@/lib/snapshotCache";
import { ExtLink, KeyValues, Missing, Num, Pill, SectionTitle, SourceLine } from "./ui";

type ColKey = keyof UrlRow;
interface Col {
  key: ColKey;
  label: string;
  width: string;
  numeric?: boolean;
}
const PRESETS: Record<string, Col[]> = {
  Indexation: [
    { key: "bucket", label: "Bucket", width: "10rem" },
    { key: "httpStatus", label: "HTTP", width: "4rem", numeric: true },
    { key: "canonicalState", label: "Canonical", width: "6rem" },
    { key: "noindex", label: "Noindex", width: "5rem" },
    { key: "googleVerdict", label: "Google verdict", width: "8rem" },
    { key: "googleCoverage", label: "Coverage", width: "12rem" },
    { key: "inspectedAt", label: "Inspected", width: "7rem" },
  ],
  Performance: [
    { key: "gscClicks", label: "GSC clicks", width: "6rem", numeric: true },
    { key: "gscImpr", label: "GSC impr.", width: "6rem", numeric: true },
    { key: "bingClicks", label: "Bing clicks", width: "6rem", numeric: true },
    { key: "words", label: "Words", width: "5rem", numeric: true },
    { key: "linkedAt", label: "Linked", width: "7rem" },
    { key: "gscAt", label: "GSC as of", width: "7rem" },
  ],
  Diagnosis: [
    { key: "cause", label: "Cause", width: "12rem" },
    { key: "confidence", label: "Confidence", width: "6rem" },
    { key: "causeAction", label: "Action", width: "14rem" },
    { key: "reason", label: "Reason", width: "16rem" },
  ],
};
const BLOCKERS = new Set([
  "FETCH_FAILED",
  "BROKEN",
  "SERVER_ERROR",
  "REDIRECTS",
  "NOINDEX",
  "ROBOTS_BLOCKED",
  "CANONICAL_ELSEWHERE",
  "NOT_HTML",
]);

function cell(row: UrlRow, col: Col) {
  const v = row[col.key];
  if (v === null || v === undefined) return <Num value={null} />;
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (col.numeric && typeof v === "number") return <Num value={v} />;
  const s = String(v);
  return /At$/.test(col.key) || col.key === "lastCrawl" ? s.slice(0, 10) : s;
}

function toCsv(rows: UrlRow[]): string {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]) as ColKey[];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return [keys.join(","), ...rows.map((r) => keys.map((k) => esc(r[k])).join(","))].join("\n");
}

export function useUrlTable() {
  const load = useServerFn(getIndexEngineSite);
  const [table, setTable] = useState<UrlTable | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchSite = async (site: string) => {
    setBusy(true);
    setError(null);
    try {
      setTable(await load({ data: { site } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { table, busy, error, fetchSite };
}

export default function UrlIntelligence({
  sites,
  site,
  state,
}: {
  sites: string[];
  site: string;
  state: ReturnType<typeof useUrlTable>;
}) {
  const [chosen, setChosen] = useState(site !== "all" ? site : (sites[0] ?? ""));
  const [query, setQuery] = useState("");
  const [bucket, setBucket] = useState("all");
  const [onlyBlocked, setOnlyBlocked] = useState(false);
  const [withClicks, setWithClicks] = useState(false);
  const [preset, setPreset] = useState<keyof typeof PRESETS>("Indexation");
  const [open, setOpen] = useState<UrlRow | null>(null);
  const parent = useRef<HTMLDivElement>(null);
  const { table, busy, error, fetchSite } = state;

  const buckets = useMemo(
    () => [...new Set((table?.rows ?? []).map((r) => r.bucket ?? "unknown"))].sort(),
    [table],
  );
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (table?.rows ?? []).filter(
      (r) =>
        (bucket === "all" || (r.bucket ?? "unknown") === bucket) &&
        (!onlyBlocked || BLOCKERS.has(r.bucket ?? "")) &&
        (!withClicks || (r.gscClicks ?? 0) > 0) &&
        (!q || r.url.toLowerCase().includes(q) || (r.title ?? "").toLowerCase().includes(q)),
    );
  }, [table, query, bucket, onlyBlocked, withClicks]);
  const cols = PRESETS[preset];
  const template = `minmax(16rem,2fr) ${cols.map((c) => c.width).join(" ")}`;
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parent.current,
    estimateSize: () => 36,
    overscan: 12,
  });

  const download = () => {
    const blob = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${table?.site ?? "site"}-urls-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (chosen) void fetchSite(chosen);
        }}
      >
        <label className="grid gap-1 text-xs">
          <span className="font-semibold">Site</span>
          <select
            value={chosen}
            onChange={(e) => setChosen(e.target.value)}
            className="h-9 rounded-lg border border-border bg-background px-2 text-sm"
          >
            {sites.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={!chosen || busy}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50"
        >
          <RefreshCw size={14} className={busy ? "animate-spin" : ""} aria-hidden />{" "}
          {table?.site === chosen ? "Reload" : "Load URLs"}
        </button>
        {table?.rows.length ? (
          <>
            <label className="grid min-w-[12rem] flex-1 gap-1 text-xs">
              <span className="font-semibold">Search URL or title</span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2 text-sm"
              />
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-semibold">Bucket</span>
              <select
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2 text-sm"
              >
                <option value="all">All</option>
                {buckets.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-semibold">Columns</span>
              <select
                value={preset}
                onChange={(e) => setPreset(e.target.value as keyof typeof PRESETS)}
                className="h-9 rounded-lg border border-border bg-background px-2 text-sm"
              >
                {Object.keys(PRESETS).map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label className="inline-flex h-9 items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={onlyBlocked}
                onChange={(e) => setOnlyBlocked(e.target.checked)}
              />{" "}
              Blocked only
            </label>
            <label className="inline-flex h-9 items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={withClicks}
                onChange={(e) => setWithClicks(e.target.checked)}
              />{" "}
              With GSC clicks
            </label>
            <button
              type="button"
              onClick={download}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted"
            >
              <Download size={14} aria-hidden /> CSV ({rows.length})
            </button>
          </>
        ) : null}
      </form>
      {error && <Missing title="Could not load the URL table" why={error} />}
      {table && table.adapter.state !== "live" && (
        <Missing
          title="Index Engine site table unavailable"
          why={table.adapter.errors.join(" · ")}
          next={table.adapter.remediation ?? undefined}
          owner="index-engine"
        />
      )}
      {table && table.rows.length > 0 && (
        <>
          <div className="text-xs text-muted-foreground" aria-live="polite">
            {rows.length.toLocaleString("en")} of {table.rows.length.toLocaleString("en")} URLs
            {table.truncated ? " (table truncated at 20,000 rows)" : ""}
          </div>
          <div
            role="table"
            aria-label={`URLs of ${table.site}`}
            aria-rowcount={rows.length + 1}
            className="overflow-hidden rounded-xl border border-border text-xs"
          >
            <div ref={parent} className="max-h-[60vh] overflow-auto">
              <div
                role="row"
                className="sticky top-0 z-10 grid min-w-max bg-muted text-[10px] font-bold uppercase tracking-[0.1em] text-muted-foreground"
                style={{ gridTemplateColumns: template }}
              >
                <span role="columnheader" className="px-3 py-2">
                  URL
                </span>
                {cols.map((c) => (
                  <span
                    role="columnheader"
                    key={c.key}
                    className={`px-3 py-2 ${c.numeric ? "text-right" : ""}`}
                  >
                    {c.label}
                  </span>
                ))}
              </div>
              <div className="relative min-w-max" style={{ height: virtual.getTotalSize() }}>
                {virtual.getVirtualItems().map((v) => {
                  const r = rows[v.index];
                  return (
                    <div
                      role="row"
                      aria-rowindex={v.index + 2}
                      key={r.url}
                      tabIndex={0}
                      onClick={() => setOpen(r)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpen(r);
                        }
                      }}
                      className="absolute left-0 grid w-full cursor-pointer items-center border-t border-border hover:bg-muted/40 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                      style={{
                        transform: `translateY(${v.start}px)`,
                        height: v.size,
                        gridTemplateColumns: template,
                      }}
                    >
                      <span role="cell" className="truncate px-3" title={r.url}>
                        {r.url.replace(/^https?:\/\/(www\.)?/, "")}
                      </span>
                      {cols.map((c) => (
                        <span
                          role="cell"
                          key={c.key}
                          className={`truncate px-3 ${c.numeric ? "text-right" : ""}`}
                        >
                          {cell(r, c)}
                        </span>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <SourceLine>
            Source: {table.prov?.endpoint} (generated {table.prov?.observedAt ?? "unknown"}, read{" "}
            {snapshotAge(table.prov?.fetchedAt)}). An empty cell is not observed; GSC numbers
            without an observation date are dropped.
          </SourceLine>
        </>
      )}
      {!table && !busy && !error && (
        <p className="text-sm text-muted-foreground">
          Choose a site and load its URL table from Index Engine.
        </p>
      )}
      <Sheet open={Boolean(open)} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          {open && (
            <>
              <SheetHeader>
                <SheetTitle className="break-all text-base">{open.title ?? open.url}</SheetTitle>
                <SheetDescription className="break-all">
                  <ExtLink href={open.url}>{open.url}</ExtLink>
                </SheetDescription>
              </SheetHeader>
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap gap-1">
                  <Pill
                    tone={
                      BLOCKERS.has(open.bucket ?? "")
                        ? "bad"
                        : open.bucket === "INDEXED"
                          ? "good"
                          : "warn"
                    }
                  >
                    {open.bucket ?? "unknown"}
                  </Pill>
                  {open.confidence && (
                    <Pill tone="neutral">Diagnosis confidence: {open.confidence}</Pill>
                  )}
                </div>
                <KeyValues
                  rows={(Object.keys(open) as ColKey[])
                    .filter((k) => k !== "url" && k !== "title")
                    .map((k) => [
                      k.replace(/([A-Z])/g, " $1").toLowerCase(),
                      open[k] === null ? "not observed" : String(open[k]),
                    ])}
                />
                <p className="text-[11px] text-muted-foreground">
                  Changes to this URL go through its owner engine (Index Engine for indexation,
                  links and prune; aeo-optimization for post edits) with approval there.
                </p>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** Architecture signals derivable from the loaded URL table; the link graph itself is not published by Index Engine. */
export function ArchitectureWorkspace({ table }: { table: UrlTable | null }) {
  if (!table || !table.rows.length)
    return (
      <Missing
        title="Load a site in URL Intelligence first"
        why="Architecture signals are computed from the same Index Engine URL table."
      />
    );
  const rows = table.rows;
  const canonicalOther = rows.filter((r) => r.canonicalState === "other");
  const redirects = rows.filter((r) => r.bucket === "REDIRECTS");
  const noindex = rows.filter((r) => r.noindex === true || r.bucket === "NOINDEX");
  const notInSitemap = rows.filter((r) => r.inSitemap === false && r.bucket === "INDEXED");
  const inSitemapBlocked = rows.filter((r) => r.inSitemap === true && BLOCKERS.has(r.bucket ?? ""));
  const neverLinked = rows.filter(
    (r) => r.bucket !== "INDEXED" && !BLOCKERS.has(r.bucket ?? "") && r.linkedAt === null,
  );
  const groups: [string, string, UrlRow[]][] = [
    [
      "Canonical points elsewhere",
      "Conflicting canonical identity; consolidation candidate",
      canonicalOther,
    ],
    ["Redirecting URLs", "Check for chains and links that still point at them", redirects],
    [
      "Noindexed",
      "Confirm each is intended (9 Dec: 7 earning pages were noindexed by mistake)",
      noindex,
    ],
    [
      "Blocked but listed in a sitemap",
      "Sitemaps should list only indexable canonicals",
      inSitemapBlocked,
    ],
    ["Indexed but missing from sitemaps", "Discovery depends on links only", notInSitemap],
    [
      "Not indexed, never linked by the engine",
      "Internal-link candidates (orphan risk)",
      neverLinked,
    ],
  ];
  return (
    <div className="space-y-3">
      <SectionTitle hint={`${table.site} · ${rows.length.toLocaleString("en")} URLs`}>
        Architecture signals
      </SectionTitle>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {groups.map(([title, hint, list]) => (
          <details key={title} className="rounded-xl border border-border p-3 text-xs">
            <summary className="cursor-pointer list-none">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold">{title}</span>
                <span className="text-lg font-extrabold tabular-nums">
                  {list.length.toLocaleString("en")}
                </span>
              </div>
              <div className="text-muted-foreground">{hint}</div>
            </summary>
            <ul className="mt-2 max-h-48 space-y-0.5 overflow-auto">
              {list.slice(0, 100).map((r) => (
                <li key={r.url} className="truncate">
                  <ExtLink href={r.url}>{r.url.replace(/^https?:\/\/(www\.)?/, "")}</ExtLink>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
      <Missing
        title="Interactive site graph, click depth and cluster map"
        why="Index Engine builds the internal link graph on the PC (engine/graph.py) but does not publish it; without it, click depth, hubs and a before/after architecture cannot be shown honestly."
        next="Add a 'graph' part to Index Engine's site upload (nodes, edges, depth) and this view renders it."
        owner="index-engine"
      />
    </div>
  );
}
