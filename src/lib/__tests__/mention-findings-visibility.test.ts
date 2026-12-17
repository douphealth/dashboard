import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Decision, StreamItem, WatchTerm, Website } from "../db";

// E2E-2: Findings > "Review saved evidence" must not turn a mention hidden on
// Mentions (muted publisher, own portfolio page) into a "Respond to mention"
// finding, and one article stored twice is one finding.

const state = vi.hoisted(() => ({
  findings: new Map<string, Decision>(),
  serial: 0,
}));
vi.mock("@/lib/db", () => ({
  genId: () => `record-${++state.serial}`,
  db: {
    decisions: {
      get: async (id: string) => state.findings.get(id),
      put: async (value: Decision) => {
        state.findings.set(value.id, { ...value });
        return value.id;
      },
      count: async () => state.findings.size,
      where: (key: keyof Decision) => ({
        equals: (value: unknown) => ({
          first: async () => [...state.findings.values()].find((row) => row[key] === value),
          toArray: async () => [...state.findings.values()].filter((row) => row[key] === value),
        }),
      }),
    },
  },
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => {}) }));
vi.mock("@/lib/cloudSync", () => ({
  markCloudRecordDirty: vi.fn(),
  queueCloudPush: vi.fn(),
  writeInBackground: (_tables: unknown, write: () => Promise<unknown>) => write(),
}));
import { generateDecisions } from "../decisions";

const websites = [
  { id: "plants", name: "Plantastic Haven", url: "https://plantastichaven.com", status: "active" },
  { id: "grow", name: "GearUpToGrow", url: "https://gearuptogrow.com", status: "active" },
] as unknown as Website[];
const watch: WatchTerm = {
  id: "w-plants",
  term: "plantastichaven.com",
  type: "domain",
  enabled: true,
  createdAt: "2026-08-01T00:00:00Z",
  mutedHosts: ["gardenreview.example.org"],
};
const mention = (id: string, patch: Partial<StreamItem>): StreamItem => ({
  id,
  kind: "mention",
  title: id,
  url: `https://news.example/${id}`,
  source: "Example",
  sourceId: watch.id,
  matchedTerm: "plantastichaven.com",
  articleProof: verifiedBody("plantastichaven.com"),
  verification: "exact-domain",
  confidence: "high",
  publishedAt: "2026-11-03T09:00:00Z",
  dateBasis: "published",
  discoveredAt: "2026-11-03T10:00:00Z",
  score: 70,
  status: "active",
  ...patch,
});
const muted = mention("muted", {
  title: "Our favourite plant care sites include plantastichaven.com",
  url: "https://gardenreview.example.org/favourites",
  sourceUrl: "https://gardenreview.example.org/",
});
const mutedCopy = mention("muted-copy", {
  title: "Our favourite plant care sites include plantastichaven.com - Garden Review",
  url: "https://news.google.com/rss/articles/CBMiMUTED",
  sourceUrl: "https://gardenreview.example.org",
});
const sister = mention("sister", {
  title: "Sister site page about plantastichaven.com",
  url: "https://gearuptogrow.com/plants",
  sourceUrl: "https://gearuptogrow.com/",
});
const external = mention("external", {
  title: "Ten houseplant blogs worth following, including plantastichaven.com",
  url: "https://houseplantjournal.example/best-blogs",
  sourceUrl: "https://houseplantjournal.example/",
});
const externalCopy = mention("external-copy", {
  title: "Ten houseplant blogs worth following, including plantastichaven.com - Houseplant Journal",
  url: "https://news.google.com/rss/articles/CBMiEXTERNAL",
  sourceUrl: "https://houseplantjournal.example",
  discoveredAt: "2026-11-03T11:00:00Z",
});

beforeEach(() => {
  state.findings.clear();
  state.serial = 0;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("mention findings follow the Mentions page", () => {
  it("skips muted and own-site mentions and makes one finding per article", async () => {
    const created = await generateDecisions({
      mentions: [muted, mutedCopy, sister, external, externalCopy],
      websites,
      watchTerms: [watch],
    });
    expect(created).toBe(1);
    const [finding] = [...state.findings.values()];
    expect(finding.title).toBe(
      "Respond to mention: Ten houseplant blogs worth following, including plantastichaven.com",
    );
    expect(finding.context).toContain("https://houseplantjournal.example/best-blogs");
  });

  it("reuses a finding saved earlier for another stored copy of the same article", async () => {
    state.findings.set("old", {
      id: "old",
      title: "Respond to mention: Ten houseplant blogs worth following",
      context: "Earlier scan",
      source: "mention",
      severity: "medium",
      status: "open",
      groupKey: `mention|${externalCopy.url}`,
      occurrences: 1,
      createdAt: "2026-11-03T11:00:00Z",
      updatedAt: "2026-11-03T11:00:00Z",
    });
    const created = await generateDecisions({
      mentions: [external, externalCopy],
      websites,
      watchTerms: [watch],
    });
    expect(created).toBe(0);
    expect(state.findings.size).toBe(1);
    expect(state.findings.get("old")?.occurrences).toBe(2);
  });
});
