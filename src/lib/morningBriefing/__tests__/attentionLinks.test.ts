// LOOP-8: "Needs your attention" opens Findings, each line opens its page, and one finding is
// listed once. OPS-3: collector failures the refreshing device saw reach the email as one line.
import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import { describe, expect, it } from "vitest";
import { render } from "@react-email/render";
import * as React from "react";
import { BRIEFING_APP_URL, briefingPlainText, buildMorningBriefing, opsHealthLine, sourceFromBackupRecords } from "../model";
import { MorningBriefingEmail } from "@/lib/email-templates/morning-briefing";

const TZ = "Europe/Athens";
const NOW = new Date("2026-11-16T05:05:00Z");
const rec = (table: string, id: string, data: Record<string, unknown>) => [`${table}::${id}`, { deleted: false, data: { id, ...data } }] as const;
const decision = (id: string, data: Record<string, unknown>) =>
  rec("decisions", id, { status: "open", severity: "high", source: "seo", occurrences: 1, createdAt: "2026-11-10", updatedAt: "2026-11-10", ...data });

const records = Object.fromEntries([
  decision("d1", { title: "Fix noindex on shop", groupKey: "seo:noindex:shop" }),
  decision("d2", { title: "Fix noindex on shop", groupKey: "seo:noindex:shop", severity: "medium" }),
  decision("d3", { title: "Overdue: Pay VAT return", groupKey: "task:overdue:a", source: "task", severity: "critical" }),
  decision("d4", { title: "Reply to the Garden Weekly mention", groupKey: "mention:garden", source: "mention", severity: "medium" }),
  rec("seoIssues", "i1", { title: "Homepage returns 500", severity: "critical", status: "open" }),
  rec("websites", "w", { name: "Shop", url: "https://shop.example", status: "active" }),
  rec("watchTerms", "t", { term: "Shop", type: "brand", enabled: true }),
  rec("streamItems", "m1", {
    articleProof: verifiedBody("Shop"),
    kind: "mention", title: "Shop reviewed", url: "https://blog.example/shop-review", source: "Blog", status: "active", verification: "exact-brand",
    confidence: "high", matchedTerm: "Shop", sourceId: "t", discoveredAt: "2026-11-16T03:00:00Z", publishedAt: "2026-11-16T02:00:00Z",
  }),
]);

describe("Needs your attention links to Findings and each page (LOOP-8)", () => {
  const b = buildMorningBriefing(sourceFromBackupRecords(records as never), { now: NOW, timeZone: TZ, calendar: [] });

  it("lists one finding once and leaves task findings out (the tasks are listed above)", () => {
    expect(b.decisions.map((d) => d.title)).toEqual(["Fix noindex on shop", "Reply to the Garden Weekly mention"]);
    expect(briefingPlainText(b)).toContain("FINDINGS WAITING");
  });

  it("opens Findings from the card and from each finding, Mentions and SEO from their lines", async () => {
    expect(b.watch.find((w) => /serious SEO/.test(w.label))?.section).toBe("seo");
    expect(b.watch.find((w) => /new verified mention/.test(w.label))?.section).toBe("mentions");
    const html = (await render(React.createElement(MorningBriefingEmail, { briefing: b }))).replace(/<!-- -->/g, "");
    const card = html.slice(html.indexOf("Needs your attention"));
    expect(card).toContain(`href="${BRIEFING_APP_URL}/?section=decisions"`);
    expect(card).toMatch(/Findings →/);
    expect(card).not.toContain("?section=review");
    expect(card).toMatch(new RegExp(`href="${BRIEFING_APP_URL.replace(/[.]/g, "\\.")}/\\?section=decisions"[^>]*>Decide: Fix noindex on shop`));
    expect(card).toMatch(/href="[^"]*\?section=seo"[^>]*>1 serious SEO issue open/);
    expect(card).toMatch(/href="[^"]*\?section=mentions"[^>]*>1 new verified mention/);
  });
});

describe("collector problems reach the email (OPS-3)", () => {
  const at = "2026-11-15T20:00:00.000Z";
  const rows = [
    { id: "mentions", label: "Mentions", status: "error", lastSuccessAt: "2026-11-12T08:00:00.000Z", error: "Provider refused the request" },
    { id: "audience", label: "Audience metrics", status: "ok", lastSuccessAt: "2026-11-13T08:00:00.000Z" },
    { id: "feeds", label: "Industry feeds", status: "ok", lastSuccessAt: "2026-11-15T19:00:00.000Z" },
    // Page-driven sources only count when they fail, never for their age.
    { id: "cloudflare", label: "Cloudflare", status: "ok", lastSuccessAt: "2026-11-01T08:00:00.000Z" },
  ];

  it("names failing collectors and background collectors that stopped updating", () => {
    const line = opsHealthLine(rows, at, TZ);
    expect(line).toMatchObject({ tone: "red", section: "settings" });
    expect(line!.label).toBe("Needs attention: Mentions failing (last worked Thu 12 Nov) · Audience metrics not updated since Fri 13 Nov");
    expect(line!.detail).toBe("Provider refused the request");
    expect(opsHealthLine(rows.slice(2), at, TZ)).toBeNull();
  });

  it("puts the line in the email, linked to Settings", async () => {
    const b = buildMorningBriefing(sourceFromBackupRecords({}), { now: NOW, timeZone: TZ, calendar: [], health: rows, healthAt: at });
    expect(b.watch[0]?.label).toMatch(/^Needs attention: Mentions failing/);
    const html = (await render(React.createElement(MorningBriefingEmail, { briefing: b }))).replace(/<!-- -->/g, "");
    expect(html).toMatch(/href="[^"]*\?section=settings"[^>]*>Needs attention: Mentions failing/);
  });
});
