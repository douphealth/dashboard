import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { describe, expect, it } from "vitest";
import type { StreamItem } from "../db";
import { EVIDENCE_LABEL, compareMentionsNewest, evidenceLabel } from "../mentionsVisit";

const row = (id: string, patch: Partial<StreamItem>): StreamItem => ({
  id,
  kind: "mention",
  title: id,
  url: `https://example.test/${id}`,
  source: "example.test",
  publishedAt: "2026-11-01T00:00:00.000Z",
  dateBasis: "published",
  discoveredAt: "2026-11-01T00:00:00.000Z",
  score: 50,
  status: "active",
  ...patch,
});

describe("newest-first puts dated coverage above undated discoveries (MN-5)", () => {
  it("sorts dated rows by publication date, then undated rows by discovery date", () => {
    const rows = [
      row("undated-today", {
        dateBasis: "discovered",
        publishedAt: "2026-11-25T12:00:00.000Z",
        discoveredAt: "2026-11-25T12:00:00.000Z",
      }),
      row("dated-yesterday", {
        publishedAt: "2026-11-24T08:00:00.000Z",
        discoveredAt: "2026-11-24T09:00:00.000Z",
      }),
      row("dated-last-week", {
        publishedAt: "2026-11-18T08:00:00.000Z",
        discoveredAt: "2026-11-25T09:00:00.000Z",
      }),
      row("undated-older", {
        dateBasis: "discovered",
        publishedAt: "2026-11-20T12:00:00.000Z",
        discoveredAt: "2026-11-20T12:00:00.000Z",
      }),
    ];
    expect([...rows].sort(compareMentionsNewest).map((item) => item.id)).toEqual([
      "dated-yesterday",
      "dated-last-week",
      "undated-today",
      "undated-older",
    ]);
  });
});

describe("source labels say exactly what is known (MN-3)", () => {
  it("names Bing web results and multi-provider agreement, and does not guess legacy providers", () => {
    expect(EVIDENCE_LABEL["bing-web"]).toBe("Bing web search");
    expect(EVIDENCE_LABEL["multi-provider"]).toBe("Found by several providers");
    expect(evidenceLabel("unknown")).toBe("Search result (provider not recorded)");
    expect(evidenceLabel("multi-news")).not.toBe("Several news sources");
  });
});

describe("unverified search hits stay out of the daily briefing (MN-6)", () => {
  it("does not surface a low-confidence search-only mention on Home", async () => {
    const { selectIntelligence } = await import("../intelligence");
    const picked = selectIntelligence({
      stream: [
        row("unverified", {
          confidence: "low",
          verification: "search-only",
          dateBasis: "published",
        }),
        row("legacy-no-body", { confidence: "high", verification: "exact-brand" }),
        row("verified", { articleProof: verifiedBody("Example"), confidence: "medium", verification: "exact-brand" }),
      ],
      websites: [],
    });
    expect(picked.map((item) => item.id)).toEqual(["verified"]);
  });
});
