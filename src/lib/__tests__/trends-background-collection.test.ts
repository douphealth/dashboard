import { describe, expect, it } from "vitest";
import { staleCollectors } from "../backgroundCollection";
import { industryRetentionIds } from "../trendRetention";
import { stableBootstrapId } from "../bootstrapIdentity";
import { canonicalWebUrl } from "../intelligenceQuality";

const now = Date.parse("2026-11-16T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

describe("intelligence collects in the background when stale (TR-12 / IN-7)", () => {
  it("collects trends when any enabled source is older than six hours or never checked", () => {
    expect(
      staleCollectors({
        now,
        feedSources: [{ enabled: true, lastCheckedAt: ago(7) }],
        watchTerms: [],
        audienceAccounts: [],
      }).industry,
    ).toBe(true);
    expect(
      staleCollectors({
        now,
        feedSources: [{ enabled: true }],
        watchTerms: [],
        audienceAccounts: [],
      }).industry,
    ).toBe(true);
    expect(
      staleCollectors({
        now,
        feedSources: [{ enabled: true, lastCheckedAt: ago(1) }],
        watchTerms: [],
        audienceAccounts: [],
      }).industry,
    ).toBe(false);
  });

  it("ignores paused sources and rules", () => {
    const stale = staleCollectors({
      now,
      feedSources: [{ enabled: false }],
      watchTerms: [{ enabled: false }],
      audienceAccounts: [],
    });
    expect(stale).toEqual({ industry: false, mentions: false, audience: false });
  });

  it("checks mentions and audience on the same staleness rule", () => {
    const stale = staleCollectors({
      now,
      feedSources: [],
      watchTerms: [{ enabled: true, lastCheckedAt: ago(8) }],
      audienceAccounts: [{ lastCheckedAt: ago(9) }],
    });
    expect(stale).toEqual({ industry: false, mentions: true, audience: true });
  });
});

describe("old archived stories are pruned safely (TR-10)", () => {
  const row = (id: string, patch: Record<string, unknown> = {}) => ({
    id,
    kind: "industry",
    url: `https://pub.example/${id}`,
    status: "archived",
    publishedAt: ago(24 * 200),
    discoveredAt: ago(24 * 200),
    ...patch,
  });

  it("removes only archived, uncaptured industry stories older than 180 days", async () => {
    const captured = row("captured");
    const captureId = await stableBootstrapId(
      "intel-capture-v2",
      JSON.stringify(["industry", canonicalWebUrl(captured.url), ""]),
    );
    const ids = await industryRetentionIds(
      [
        row("old"),
        captured,
        row("legacy-captured"),
        row("active", { status: "active" }),
        row("recent", { discoveredAt: ago(24 * 10) }),
        row("mention", { kind: "mention" }),
      ] as never,
      new Set([captureId, "intel-capture-legacy-captured"]),
      now,
    );
    expect(ids).toEqual(["old"]);
  });
});
