// @vitest-environment jsdom
import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, type Decision, type SEOIssue, type StreamItem, type Task } from "../db";
import {
  actOnDecision,
  generateDecisions,
  mergeDuplicateDecisions,
  observeFindings,
  reconcileDecisions,
  reopenDecision,
} from "../decisions";

// LOOP-2 / BG-4: the findings engine must be safe to run automatically:
// no writes when nothing changed, one id per finding on every device, no
// false weekly regressions, and fixed problems clear themselves.

const issue = (id: string, patch: Partial<SEOIssue> = {}): SEOIssue =>
  ({
    id,
    websiteId: "site-a",
    category: "indexing",
    severity: "high",
    title: `Problem ${id}`,
    status: "open",
    observedAt: "2026-11-01T09:00:00Z",
    source: "manual",
    createdAt: "2026-11-01T09:00:00Z",
    updatedAt: "2026-11-01T09:00:00Z",
    ...patch,
  }) as SEOIssue;

const mention = (n: number): StreamItem => ({
  id: `m-${n}`,
  kind: "mention",
  title: `Coverage ${n}`,
  url: `https://news-${n}.example/story-${n}`,
  source: "Example",
  sourceId: "watch-a",
  matchedTerm: "example.com",
  articleProof: verifiedBody("example.com"),
  verification: "exact-domain",
  publishedAt: "2026-11-02T09:00:00Z",
  dateBasis: "published",
  discoveredAt: `2026-11-02T${String(n % 24).padStart(2, "0")}:00:00Z`,
  score: 50,
  status: "active",
});

async function reset() {
  await Promise.all([db.decisions.clear(), db.tasks.clear(), db.auditLog.clear()]);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T14:00:00Z"));
  await reset();
});
afterEach(() => vi.useRealTimers());

describe("findings engine", () => {
  it("writes nothing when a rescan the same day sees the same evidence", async () => {
    const issues = Array.from({ length: 25 }, (_, i) => issue(`i${i}`));
    expect(await generateDecisions({ seoIssues: issues })).toBe(25);
    const before = JSON.stringify(await db.decisions.toArray());
    let writes = 0;
    const count = () => {
      writes++;
    };
    db.decisions.hook("updating", count);
    db.decisions.hook("creating", count);
    try {
      expect(await generateDecisions({ seoIssues: issues })).toBe(0);
    } finally {
      db.decisions.hook("updating").unsubscribe(count);
      db.decisions.hook("creating").unsubscribe(count);
    }
    expect(writes).toBe(0);
    expect(JSON.stringify(await db.decisions.toArray())).toBe(before);
  });

  it("counts a repeat observation at most once per day", async () => {
    await generateDecisions({ seoIssues: [issue("a")] });
    vi.setSystemTime(new Date("2026-11-04T14:00:00Z"));
    await generateDecisions({ seoIssues: [issue("a")] });
    await generateDecisions({ seoIssues: [issue("a")] });
    const [row] = await db.decisions.toArray();
    expect(row.occurrences).toBe(2);
    expect(row.lastSeenOn).toBe("2026-11-04");
    // A daily sighting is not a material change.
    expect(row.updatedAt).toBe("2026-11-03T14:00:00.000Z");
  });

  it("gives the same finding the same id on two devices", async () => {
    await generateDecisions({ seoIssues: [issue("a"), issue("b")] });
    const first = (await db.decisions.toArray()).map((d) => d.id).sort();
    await reset();
    await generateDecisions({ seoIssues: [issue("a"), issue("b")] });
    const second = (await db.decisions.toArray()).map((d) => d.id).sort();
    expect(second).toEqual(first);
    expect(first.every((id) => id.startsWith("decision-v1-"))).toBe(true);
  });

  it("does not reopen an acted finding while its task is still open", async () => {
    await generateDecisions({ seoIssues: [issue("a", { title: "Sitemap missing" })] });
    const [finding] = await db.decisions.toArray();
    await actOnDecision(finding);
    vi.setSystemTime(new Date("2026-11-11T14:00:00Z"));
    await generateDecisions({ seoIssues: [issue("a", { title: "Sitemap missing" })] });
    const after = await db.decisions.get(finding.id);
    expect(after?.status).toBe("acted");
    expect(after?.regressions ?? 0).toBe(0);
  });

  it("reopens as 'Fix did not work' when the task is done and the evidence is still observed", async () => {
    await generateDecisions({ seoIssues: [issue("a", { title: "Sitemap missing" })] });
    const [finding] = await db.decisions.toArray();
    const taskId = await actOnDecision(finding);
    await db.tasks.update(taskId, { status: "done", completedAt: "2026-11-04T10:00:00Z" });
    // SEO fixes get 14 days to show up before they count as failed.
    vi.setSystemTime(new Date("2026-11-12T14:00:00Z"));
    await generateDecisions({ seoIssues: [issue("a", { title: "Sitemap missing" })] });
    expect((await db.decisions.get(finding.id))?.status).toBe("acted");
    vi.setSystemTime(new Date("2026-11-19T14:00:00Z"));
    await generateDecisions({ seoIssues: [issue("a", { title: "Sitemap missing" })] });
    const after = await db.decisions.get(finding.id);
    expect(after?.status).toBe("open");
    expect(after?.regressions).toBe(1);
    expect(after?.resolutionNote).toMatch(/Fix did not work/);
  });

  it("clears findings the source no longer reports, only for complete scopes", async () => {
    await generateDecisions({ seoIssues: [issue("a"), issue("b")] });
    const seo = observeFindings({ seoIssues: [issue("a"), issue("b", { status: "resolved" })] });
    const cleared = await reconcileDecisions({
      observations: seo.observations,
      completeScopes: new Set(["seo"]),
    });
    expect(cleared).toBe(1);
    const rows = await db.decisions.toArray();
    const b = rows.find((d) => d.sourceRef === "b");
    expect(b?.status).toBe("cleared");
    expect(b?.resolutionNote).toMatch(
      /^Cleared automatically: SEO no longer reports this \(checked 2026-11-03\)/,
    );
    expect(rows.find((d) => d.sourceRef === "a")?.status).toBe("open");
    // Incomplete scope: nothing is cleared.
    await generateDecisions({ seoIssues: [issue("a"), issue("c")] });
    expect(await reconcileDecisions({ observations: [], completeScopes: new Set() })).toBe(0);
  });

  it("reopens a cleared finding as a regression when the problem comes back", async () => {
    await generateDecisions({ seoIssues: [issue("a")] });
    await reconcileDecisions({ observations: [], completeScopes: new Set(["seo"]) });
    expect((await db.decisions.toArray())[0].status).toBe("cleared");
    await generateDecisions({ seoIssues: [issue("a")] });
    const [row] = await db.decisions.toArray();
    expect(row.status).toBe("open");
    expect(row.regressions).toBe(1);
  });

  it("observes every verified mention, not only the newest 40", async () => {
    const mentions = Array.from({ length: 45 }, (_, i) => mention(i));
    expect(await generateDecisions({ mentions })).toBe(45);
    const seen = observeFindings({ mentions });
    expect(seen.observations.filter((o) => o.groupKey.startsWith("mention|"))).toHaveLength(45);
  });

  it("expires a mention finding older than 30 days instead of saying the source dropped it", async () => {
    await generateDecisions({ mentions: [mention(1)] });
    vi.setSystemTime(new Date("2026-12-10T14:00:00Z"));
    const seen = observeFindings({ mentions: [mention(1)] });
    await reconcileDecisions({
      observations: seen.observations,
      completeScopes: seen.completeScopes,
    });
    const [row] = await db.decisions.toArray();
    expect(row.status).toBe("cleared");
    expect(row.resolutionNote).toBe("Expired: mention older than 30 days");
  });

  it("keeps the oldest copy of a cross-device duplicate and marks the others merged", async () => {
    const base: Decision = {
      id: "legacy-a",
      title: "Review overdue task: Renew hosting plan",
      context: "x",
      source: "seo",
      severity: "high",
      status: "open",
      groupKey: "seo|site-a|indexing|renew",
      occurrences: 1,
      createdAt: "2026-10-01T00:00:00Z",
      updatedAt: "2026-10-01T00:00:00Z",
    };
    await db.decisions.bulkPut([
      base,
      {
        ...base,
        id: "legacy-b",
        status: "acted",
        linkedTaskId: "t-1",
        createdAt: "2026-10-02T00:00:00Z",
        updatedAt: "2026-10-05T00:00:00Z",
      },
    ]);
    expect(await mergeDuplicateDecisions()).toBe(1);
    const a = await db.decisions.get("legacy-a");
    const b = await db.decisions.get("legacy-b");
    // The newest decision wins on the canonical row, and nothing is deleted.
    expect(a?.status).toBe("acted");
    expect(a?.linkedTaskId).toBe("t-1");
    expect(b?.status).toBe("cleared");
    expect(b?.mergedInto).toBe("legacy-a");
    expect(b?.resolutionNote).toBe("Merged duplicate of legacy-a");
    expect(await mergeDuplicateDecisions()).toBe(0);
  });

  it("never revives a merged duplicate", async () => {
    await db.decisions.bulkPut([
      {
        id: "keep",
        title: "Problem a",
        context: "x",
        source: "seo",
        severity: "high",
        status: "open",
        groupKey: "seo|site-a|indexing|problem a",
        occurrences: 1,
        createdAt: "2026-10-01T00:00:00Z",
        updatedAt: "2026-10-01T00:00:00Z",
      },
      {
        id: "copy",
        title: "Problem a",
        context: "x",
        source: "seo",
        severity: "high",
        status: "cleared",
        mergedInto: "keep",
        groupKey: "seo|site-a|indexing|problem a",
        occurrences: 1,
        createdAt: "2026-09-01T00:00:00Z",
        updatedAt: "2026-10-01T00:00:00Z",
      },
    ]);
    await generateDecisions({ seoIssues: [issue("a")] });
    expect((await db.decisions.get("copy"))?.status).toBe("cleared");
    expect((await db.decisions.get("keep"))?.occurrences).toBe(2);
  });

  it("does not raise findings from overdue tasks (Review and the email list them)", async () => {
    const task = {
      id: "t-old",
      title: "Renew hosting plan",
      priority: "high",
      status: "todo",
      dueDate: "2026-09-01",
      category: "ops",
      description: "",
      linkedProject: "",
      subtasks: [],
      createdAt: "2026-08-01T00:00:00Z",
    } as Task;
    expect(await generateDecisions({ tasks: [task] })).toBe(0);
  });
});

describe("reopening from the Cleared tab", () => {
  it("reopens a cleared finding but refuses a merged copy", async () => {
    await generateDecisions({ seoIssues: [issue("a")] });
    await reconcileDecisions({ observations: [], completeScopes: new Set(["seo"]) });
    const [cleared] = await db.decisions.toArray();
    await reopenDecision(cleared);
    expect((await db.decisions.get(cleared.id))?.status).toBe("open");
    const copy: Decision = { ...cleared, id: "copy", status: "cleared", mergedInto: cleared.id };
    await db.decisions.put(copy);
    await expect(reopenDecision(copy)).rejects.toThrow(/merged/i);
    expect((await db.decisions.get("copy"))?.status).toBe("cleared");
  });
});
