import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Github, Play, Search, Star, Globe } from "lucide-react";
import { REPO_GROUPS } from "@/lib/controlRoom/types";
import { filterLaunchpad, type LaunchpadRow, type Lifecycle } from "@/lib/controlRoom/model";
import { snapshotAge } from "@/lib/snapshotCache";
import { Pill, ExtLink } from "./ui";

const FAVORITES_KEY = "mc-control-room-favorites-v1";
const DEFAULT_FAVORITES = [
  "index-engine",
  "aeo-optimization",
  "amazon-optimization",
  "backlink-command-center",
  "mission-control-21072026",
];

const LIFECYCLE: Record<
  Lifecycle,
  { label: string; tone: "good" | "neutral" | "unknown" | "warn" }
> = {
  active: { label: "Active", tone: "good" },
  dormant: { label: "Dormant", tone: "neutral" },
  variant: { label: "Variant", tone: "neutral" },
  archived: { label: "Archived", tone: "neutral" },
  fork: { label: "Fork", tone: "neutral" },
  outside: { label: "Outside portfolio", tone: "neutral" },
  unclassified: { label: "Unclassified", tone: "warn" },
};

function useFavorites() {
  const [favorites, setFavorites] = useState<Set<string>>(() => new Set(DEFAULT_FAVORITES));
  useEffect(() => {
    try {
      const raw = localStorage.getItem(FAVORITES_KEY);
      if (raw) setFavorites(new Set(JSON.parse(raw) as string[]));
    } catch {
      /* device preference only */
    }
  }, []);
  const toggle = (repo: string) =>
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(repo)) next.delete(repo);
      else next.add(repo);
      try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  return { favorites, toggle };
}

const hostOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.hostname + (u.pathname !== "/" ? u.pathname.replace(/\/$/, "") : "");
  } catch {
    return url;
  }
};

function RepoCard({
  row,
  favorite,
  onFavorite,
}: {
  row: LaunchpadRow;
  favorite: boolean;
  onFavorite: () => void;
}) {
  const lc = LIFECYCLE[row.lifecycle];
  return (
    <li className="group flex min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-card/60 p-3 transition hover:border-primary/40">
      <div className="flex min-w-0 items-start gap-2">
        <button
          type="button"
          onClick={onFavorite}
          aria-pressed={favorite}
          aria-label={
            (favorite ? "Remove " : "Add ") +
            row.repo +
            (favorite ? " from favorites" : " to favorites")
          }
          className="-m-1 inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-muted-foreground hover:text-warning focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          <Star size={15} className={favorite ? "fill-warning text-warning" : ""} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[13px] font-semibold" title={row.repo}>
            {row.repo}
          </div>
          <div className="truncate text-[11px] text-muted-foreground" title={row.note ?? undefined}>
            {row.variantOf ? `Variant of ${row.variantOf}` : (row.note ?? row.role)}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Pill tone={lc.tone}>{lc.label}</Pill>
        <Pill tone={row.ci.tone} title={row.ci.title}>
          CI: {row.ci.label}
        </Pill>
        <Pill tone={row.deploy.tone} title={row.deploy.title}>
          {row.deploy.label}
        </Pill>
        {row.visibility === "private" && <Pill tone="neutral">Private</Pill>}
      </div>
      {row.sites.length > 0 && (
        <div className="truncate text-[11px] text-muted-foreground" title={row.sites.join(", ")}>
          {row.sites.length > 3 ? `${row.sites.length} sites` : row.sites.join(" · ")}
        </div>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-x-1 border-t border-border/60 pt-1.5">
        <ExtLink href={row.githubUrl}>
          <Github size={12} aria-hidden /> GitHub
        </ExtLink>
        {row.primaryLink && (
          <ExtLink href={row.primaryLink.url}>
            <Globe size={12} aria-hidden />
            <span className="max-w-[11rem] truncate">
              {row.primaryLink.kind === "dashboard" ? "Dashboard" : hostOf(row.primaryLink.url)}
            </span>
          </ExtLink>
        )}
        <ExtLink href={row.actionsUrl}>
          <Play size={12} aria-hidden /> Runs
        </ExtLink>
        <span
          className="ml-auto text-[10px] text-muted-foreground"
          title={row.lastCheck ?? "Not checked"}
        >
          {row.lastCheck ? "checked " + snapshotAge(row.lastCheck) : "not checked"}
        </span>
      </div>
    </li>
  );
}

export default function RepositoryDock({
  rows,
  site,
  sites,
  onSite,
}: {
  rows: LaunchpadRow[];
  site: string;
  sites: string[];
  onSite: (site: string) => void;
}) {
  const { favorites, toggle } = useFavorites();
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [groups, setGroups] = useState<Set<string> | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [showRetired, setShowRetired] = useState(false);
  // Groups start collapsed so the KPI strip and top actions stay near the fold; a search or group filter opens them.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const visible = useMemo(
    () => filterLaunchpad(rows, { query, site, groups, favoritesOnly, favorites, showRetired }),
    [rows, query, site, groups, favoritesOnly, favorites, showRetired],
  );
  const order = [...REPO_GROUPS, "Unclassified"] as string[];
  const byGroup = order
    .map((g) => ({ group: g, items: visible.filter((r) => r.group === g) }))
    .filter((g) => g.items.length);
  const favoriteRows = visible.filter((r) => favorites.has(r.repo));
  const hidden = rows.length - visible.length;

  const toggleGroup = (g: string) =>
    setGroups((prev) => {
      const next = new Set(prev ?? []);
      if (next.has(g)) next.delete(g);
      else next.add(g);
      return next.size ? next : null;
    });

  return (
    <section
      aria-labelledby="cr-dock-title"
      className="rounded-2xl border border-border bg-background/60 p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls="cr-dock-body"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
          <span id="cr-dock-title" className="text-sm font-bold">
            Repositories
          </span>
          <span className="text-xs text-muted-foreground">
            {visible.length} shown{hidden ? ` · ${hidden} hidden by filters` : ""}
          </span>
        </button>
        <div className="ml-auto flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label className="relative w-full min-w-0 sm:w-64 sm:flex-none">
            <span className="sr-only">Search repositories</span>
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search repo, site or capability"
              className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-2 text-sm"
            />
          </label>
          <label className="flex w-full items-center gap-1.5 text-xs sm:w-auto">
            <span className="sr-only sm:not-sr-only">Site</span>
            <select
              value={site}
              onChange={(e) => onSite(e.target.value)}
              className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm sm:w-auto sm:max-w-[13rem]"
            >
              <option value="all">All sites</option>
              {sites.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {open && (
        <div id="cr-dock-body" className="mt-3 space-y-3">
          <div
            className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible"
            role="group"
            aria-label="Filter by group"
          >
            {REPO_GROUPS.map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={groups?.has(g) ?? false}
                onClick={() => toggleGroup(g)}
                className={`min-h-8 shrink-0 whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${
                  groups?.has(g)
                    ? "border-foreground bg-foreground text-background"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {g}
              </button>
            ))}
            <span className="mx-1 hidden h-6 w-px self-center bg-border sm:block" aria-hidden />
            <button
              type="button"
              aria-pressed={favoritesOnly}
              onClick={() => setFavoritesOnly((v) => !v)}
              className={`min-h-8 shrink-0 whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold ${favoritesOnly ? "border-warning bg-warning/15 text-foreground" : "border-border text-muted-foreground"}`}
            >
              ★ Favorites
            </button>
            <button
              type="button"
              aria-pressed={showRetired}
              onClick={() => setShowRetired((v) => !v)}
              className={`min-h-8 shrink-0 whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold ${showRetired ? "border-foreground text-foreground" : "border-border text-muted-foreground"}`}
            >
              Show variants, archived, forks
            </button>
          </div>
          {!favoritesOnly && favoriteRows.length > 0 && (
            <div>
              <h3 className="mb-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-muted-foreground">
                Favorites
              </h3>
              <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                {favoriteRows.map((r) => (
                  <RepoCard
                    key={"fav-" + r.repo}
                    row={r}
                    favorite
                    onFavorite={() => toggle(r.repo)}
                  />
                ))}
              </ul>
            </div>
          )}
          {byGroup.map(({ group, items }) => {
            const isCollapsed = !(
              expanded.has(group) ||
              query.trim() ||
              groups?.has(group) ||
              favoritesOnly
            );
            const failing = items.filter(
              (r) => r.ci.tone === "bad" || r.deploy.tone === "bad",
            ).length;
            return (
              <div key={group}>
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() =>
                    setExpanded((prev) => {
                      const next = new Set(prev);
                      if (next.has(group)) next.delete(group);
                      else next.add(group);
                      return next;
                    })
                  }
                  className="mb-1.5 inline-flex min-h-8 items-center gap-1 text-[11px] font-bold uppercase tracking-[0.16em] text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                >
                  {isCollapsed ? (
                    <ChevronRight size={13} aria-hidden />
                  ) : (
                    <ChevronDown size={13} aria-hidden />
                  )}
                  {group} · {items.length}
                  {failing > 0 && (
                    <span className="ml-1 normal-case tracking-normal text-destructive">
                      {failing} need attention
                    </span>
                  )}
                </button>
                {!isCollapsed && (
                  <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    {items.map((r) => (
                      <RepoCard
                        key={r.repo}
                        row={r}
                        favorite={favorites.has(r.repo)}
                        onFavorite={() => toggle(r.repo)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          {byGroup.length === 0 && (
            <p className="text-sm text-muted-foreground">No repository matches these filters.</p>
          )}
        </div>
      )}
    </section>
  );
}
