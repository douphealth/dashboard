import type { SidebarLayout } from "./sidebarLayout";
import type { WorkspaceGroup, WorkspaceSection } from "./workspaceCatalog";

/** Device-local usage: how often and when each section was last opened. */
export type SectionVisits = Record<string, { count: number; last: string }>;
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const MAX_TRACKED = 200;
const DAY = 86_400_000;

/** Sections a smart change never hides, so the owner can always get back. */
export const ALWAYS_VISIBLE = ["dashboard", "settings"];
/** Usage needed before "unused" means anything. */
export const MIN_VISITS_FOR_HIDE = 40;
export const MIN_VISITS_FOR_SUGGESTIONS = 10;

export function sanitizeVisits(value: unknown): SectionVisits {
  const out: SectionVisits = {};
  if (!value || typeof value !== "object") return out;
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!validId(id) || id === "__proto__" || !entry || typeof entry !== "object") continue;
    const { count, last } = entry as Record<string, unknown>;
    if (typeof count === "number" && Number.isFinite(count) && count > 0 && typeof last === "string" && !Number.isNaN(Date.parse(last)))
      out[id] = { count: Math.min(Math.floor(count), 1_000_000), last };
  }
  return out;
}

export function recordVisit(visits: SectionVisits, id: string, now = new Date()): SectionVisits {
  if (!validId(id)) return visits;
  const next = { ...visits, [id]: { count: (visits[id]?.count ?? 0) + 1, last: now.toISOString() } };
  const ids = Object.keys(next);
  if (ids.length <= MAX_TRACKED) return next;
  ids.sort((a, b) => Date.parse(next[a].last) - Date.parse(next[b].last));
  for (const old of ids.slice(0, ids.length - MAX_TRACKED)) delete next[old];
  return next;
}

export const totalVisits = (visits: SectionVisits) => Object.values(visits).reduce((sum, v) => sum + v.count, 0);
const daysSince = (iso: string | undefined, now: Date) => (iso ? (now.getTime() - Date.parse(iso)) / DAY : Infinity);

export function usageLabel(visit: SectionVisits[string] | undefined, now = new Date()): string {
  if (!visit) return "Never opened";
  const days = Math.floor(daysSince(visit.last, now));
  const when = days < 1 ? "today" : days === 1 ? "yesterday" : days < 30 ? `${days}d ago` : `${Math.floor(days / 30)}mo ago`;
  return `${visit.count} ${visit.count === 1 ? "open" : "opens"} · ${when}`;
}

export interface NavState { layout: SidebarLayout; pins: string[] }
export interface NavSuggestion { key: string; kind: "pin" | "unpin" | "show" | "hide"; sectionId: string; label: string; reason: string }

/**
 * Suggestions are derived only from this device's real usage. Nothing is
 * suggested until there is enough history, and nothing is ever applied
 * without the owner pressing a button.
 */
export function navigationSuggestions(
  sections: readonly WorkspaceSection[],
  { layout, pins }: NavState,
  visits: SectionVisits,
  maxPins: number,
  now = new Date(),
): NavSuggestion[] {
  const total = totalVisits(visits);
  if (total < MIN_VISITS_FOR_SUGGESTIONS) return [];
  const hidden = new Set(layout.hiddenSections);
  const out: NavSuggestion[] = [];
  const byUse = [...sections].filter(s => visits[s.id]).sort((a, b) => visits[b.id].count - visits[a.id].count);
  const top = new Set(byUse.slice(0, 6).map(s => s.id));

  let room = maxPins - pins.length;
  for (const s of byUse) {
    const v = visits[s.id];
    if (out.filter(x => x.kind === "pin").length >= 3 || room <= 0) break;
    if (!pins.includes(s.id) && !hidden.has(s.id) && top.has(s.id) && v.count >= 5 && daysSince(v.last, now) <= 14) {
      out.push({ key: `pin:${s.id}`, kind: "pin", sectionId: s.id, label: s.label, reason: `One of your most-used sections (${v.count} opens)` });
      room--;
    }
  }
  for (const s of sections) {
    const v = visits[s.id];
    if (hidden.has(s.id) && v && v.count >= 2 && daysSince(v.last, now) <= 14)
      out.push({ key: `show:${s.id}`, kind: "show", sectionId: s.id, label: s.label, reason: `Hidden, but you opened it ${v.count} times recently` });
  }
  if (total >= MIN_VISITS_FOR_HIDE) {
    for (const id of pins) {
      const s = sections.find(x => x.id === id);
      if (!s || ALWAYS_VISIBLE.includes(id)) continue;
      const v = visits[id];
      if (!v || daysSince(v.last, now) > 30)
        out.push({ key: `unpin:${id}`, kind: "unpin", sectionId: id, label: s.label, reason: v ? "Pinned, but not opened in over a month" : "Pinned, but never opened" });
    }
    let hides = 0;
    for (const s of sections) {
      if (hides >= 5) break;
      if (hidden.has(s.id) || pins.includes(s.id) || ALWAYS_VISIBLE.includes(s.id)) continue;
      const v = visits[s.id];
      if (!v || daysSince(v.last, now) > 45) {
        out.push({ key: `hide:${s.id}`, kind: "hide", sectionId: s.id, label: s.label, reason: v ? "Not opened in over 6 weeks" : "Never opened" });
        hides++;
      }
    }
  }
  return out;
}

export function applySuggestion(state: NavState, suggestion: NavSuggestion, maxPins: number): NavState {
  const { layout, pins } = state;
  const id = suggestion.sectionId;
  switch (suggestion.kind) {
    case "pin": return pins.includes(id) || pins.length >= maxPins ? state : { layout, pins: [...pins, id] };
    case "unpin": return { layout, pins: pins.filter(p => p !== id) };
    case "show": return { layout: { ...layout, hiddenSections: layout.hiddenSections.filter(h => h !== id) }, pins };
    case "hide":
      if (ALWAYS_VISIBLE.includes(id) || layout.hiddenSections.includes(id)) return state;
      return { layout: { ...layout, hiddenSections: [...layout.hiddenSections, id] }, pins };
  }
}

export interface NavPreset { id: string; label: string; description: string; groups?: WorkspaceGroup[]; mostUsed?: number }
export const NAV_PRESETS: NavPreset[] = [
  { id: "everything", label: "Everything", description: "Show every section" },
  { id: "daily", label: "Daily focus", description: "Planning and review only", groups: ["Focus", "Operate"] },
  { id: "business", label: "Business", description: "Planning, growth and intelligence", groups: ["Focus", "Growth", "Intelligence", "Operate"] },
  { id: "builder", label: "Builder", description: "Planning, sites, code and hosting", groups: ["Focus", "Growth", "Tools"] },
  { id: "most-used", label: "My most used", description: "Your 12 most-opened sections", mostUsed: 12 },
];

/**
 * A preset only changes which sections are visible. Pinned sections, custom
 * workspaces, names, categories and order are kept; it never touches data.
 */
export function applyPreset(sections: readonly WorkspaceSection[], state: NavState, preset: NavPreset, visits: SectionVisits): NavState {
  const keep = new Set([...ALWAYS_VISIBLE, ...state.pins]);
  let visible: (s: WorkspaceSection) => boolean = () => true;
  if (preset.groups) { const groups = new Set<WorkspaceGroup>([...preset.groups, "Custom"]); visible = s => groups.has(s.group); }
  if (preset.mostUsed) {
    const top = new Set([...sections].filter(s => visits[s.id]).sort((a, b) => visits[b.id].count - visits[a.id].count).slice(0, preset.mostUsed).map(s => s.id));
    visible = s => top.has(s.id);
  }
  const hiddenSections = sections.filter(s => !keep.has(s.id) && !visible(s)).map(s => s.id);
  return { layout: { ...state.layout, hiddenSections }, pins: state.pins };
}

/** Text search over the shown name, original name, description and keywords. */
export function matchesSection(section: WorkspaceSection & { originalLabel?: string }, query: string): boolean {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = [section.label, section.originalLabel ?? "", section.description, ...(section.keywords ?? []), section.group].join(" ").toLocaleLowerCase();
  return terms.every(t => hay.includes(t));
}
