import { describe, expect, it } from "vitest";
import { defaultSidebarLayout, sanitizeSidebarLayout, withCustomLabels } from "../sidebarLayout";
import { WORKSPACE_SECTIONS } from "../workspaceCatalog";
import {
  MIN_VISITS_FOR_SUGGESTIONS, NAV_PRESETS, applyPreset, applySuggestion, matchesSection, navigationSuggestions,
  recordVisit, sanitizeVisits, type SectionVisits,
} from "../navigationSmart";
import { sanitizeNavigation } from "../navigationPreferences";

const now = new Date("2026-11-14T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const visits = (entries: Record<string, [number, number]>): SectionVisits =>
  Object.fromEntries(Object.entries(entries).map(([id, [count, days]]) => [id, { count, last: ago(days) }]));
const state = (pins: string[] = [], hidden: string[] = []) => ({ layout: { ...defaultSidebarLayout(), hiddenSections: hidden }, pins });

describe("navigation suggestions", () => {
  it("suggests nothing before 10 visits", () => {
    expect(navigationSuggestions(WORKSPACE_SECTIONS, state(), visits({ seo: [MIN_VISITS_FOR_SUGGESTIONS - 1, 0] }), 24, now)).toEqual([]);
  });
  it("suggests pinning a frequently used, recent, unpinned section", () => {
    const s = navigationSuggestions(WORKSPACE_SECTIONS, state(), visits({ seo: [12, 1] }), 24, now);
    expect(s.map(x => x.key)).toContain("pin:seo");
  });
  it("suggests showing a hidden section that is still being opened", () => {
    const s = navigationSuggestions(WORKSPACE_SECTIONS, state([], ["vercel"]), visits({ vercel: [3, 2], tasks: [10, 0] }), 24, now);
    expect(s.map(x => x.key)).toContain("show:vercel");
  });
  it("never suggests hiding before 40 visits, and never hides Today or Settings", () => {
    expect(navigationSuggestions(WORKSPACE_SECTIONS, state(), visits({ tasks: [39, 0] }), 24, now).some(x => x.kind === "hide")).toBe(false);
    const s = navigationSuggestions(WORKSPACE_SECTIONS, state(), visits({ tasks: [60, 0] }), 24, now);
    expect(s.some(x => x.kind === "hide")).toBe(true);
    expect(s.some(x => x.kind === "hide" && ["dashboard", "settings"].includes(x.sectionId))).toBe(false);
  });
  it("applying a hide suggestion keeps Today visible", () => {
    const next = applySuggestion(state(), { key: "hide:dashboard", kind: "hide", sectionId: "dashboard", label: "Today", reason: "" }, 24);
    expect(next.layout.hiddenSections).not.toContain("dashboard");
  });
});

describe("quick layouts", () => {
  it("Daily focus hides other groups but keeps pins, Today and Settings", () => {
    const daily = NAV_PRESETS.find(p => p.id === "daily")!;
    const next = applyPreset(WORKSPACE_SECTIONS, state(["cloudflare"]), daily, {});
    expect(next.layout.hiddenSections).toContain("seo");
    expect(next.layout.hiddenSections).not.toContain("cloudflare");
    expect(next.layout.hiddenSections).not.toContain("settings");
    expect(next.layout.hiddenSections).not.toContain("tasks");
    expect(next.pins).toEqual(["cloudflare"]);
  });
  it("Everything shows every section", () => {
    const next = applyPreset(WORKSPACE_SECTIONS, state([], ["seo", "vercel"]), NAV_PRESETS.find(p => p.id === "everything")!, {});
    expect(next.layout.hiddenSections).toEqual([]);
  });
});

describe("section names and usage", () => {
  it("custom names survive saving and keep the original for search", () => {
    const layout = sanitizeSidebarLayout({ ...defaultSidebarLayout(), labels: { cloudflare: "Hosting" } });
    const cf = withCustomLabels(WORKSPACE_SECTIONS, layout).find(s => s.id === "cloudflare")!;
    expect(cf.label).toBe("Hosting");
    expect(matchesSection(cf, "cloudflare")).toBe(true);
  });
  it("counts visits and keeps them through saving", () => {
    const v = recordVisit(recordVisit({}, "tasks", now), "tasks", now);
    expect(v.tasks.count).toBe(2);
    expect(sanitizeNavigation({ sectionVisits: v }).sectionVisits).toEqual(v);
    expect(sanitizeVisits({ tasks: { count: "x" } })).toEqual({});
  });
});
