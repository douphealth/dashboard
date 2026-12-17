// @vitest-environment jsdom
// MERGE-1: background work (the signal sweep, the Worker merge) on a browser whose copy may be
// old must never replace what the owner decided on another device. Real cloud sync, Dexie, the
// sweep and the Worker merge; only Google Drive is faked.
import { verifiedBody } from "@/lib/__tests__/mentionEvidenceFixture";
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

type DriveFile = { id: string; name: string; modifiedTime: string; content: string };
const drive = new Map<string, DriveFile>();
let tick = 0;
const nextTime = () => new Date(Date.UTC(2026, 10, 20) + ++tick * 1000).toISOString();
(globalThis as { fetch: unknown }).fetch = async (input: unknown, init: RequestInit = {}) => {
  const url = String(input);
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  if (url.startsWith("https://openidconnect.googleapis.com"))
    return json({ email: "owner@example.com" });
  if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
    const parts = String(init.body)
      .split(/--mc_[^\r\n]+/)
      .filter((part) => part.includes("\r\n\r\n"));
    const meta = JSON.parse(parts[0].split("\r\n\r\n")[1].trim());
    const content = parts[1].split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, "");
    const match = url.match(/files\/([^?]+)\?/);
    const id = match ? decodeURIComponent(match[1]) : `file-${drive.size + 1}`;
    drive.set(id, {
      id,
      name: meta.name ?? drive.get(id)?.name,
      modifiedTime: nextTime(),
      content,
    });
    return json({ id, modifiedTime: drive.get(id)!.modifiedTime });
  }
  if (url.startsWith("https://www.googleapis.com/drive/v3/files?"))
    return json({
      files: [...drive.values()].map(({ id, name, modifiedTime }) => ({ id, name, modifiedTime })),
    });
  const media = url.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
  if (media) return new Response(drive.get(decodeURIComponent(media[1]))!.content, { status: 200 });
  throw new Error(`unexpected request ${url}`);
};
Object.defineProperty(navigator, "locks", {
  value: {
    request: async (_name: string, options: unknown, callback?: (lock: unknown) => unknown) =>
      typeof options === "function" ? (options as (lock: unknown) => unknown)({}) : callback!({}),
  },
  configurable: true,
});
vi.mock("@/lib/growthData.functions", () => ({
  getSearchPerformance: vi.fn(async () => {
    throw new Error("offline");
  }),
}));
vi.mock("@/lib/wpProbe.functions", () => ({
  probeWordPressSites: vi.fn(async () => {
    throw new Error("offline");
  }),
}));
vi.mock("@/lib/cloudflareControl.functions", () => ({
  getCloudflareManifest: vi.fn(async () => {
    throw new Error("offline");
  }),
  getCloudflareInventoryPart: vi.fn(),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const signIn = () =>
  localStorage.setItem(
    "mc_google_access_token_v1",
    JSON.stringify({
      access_token: "tok",
      expires_at: Date.now() + 50 * 60_000,
      scope: "https://www.googleapis.com/auth/drive.appdata",
    }),
  );
const otherDevice = (name: string, records: Record<string, unknown>, at: string) =>
  drive.set(name, {
    id: name,
    name: `mission-control-sync-v2-${name}.json`,
    modifiedTime: nextTime(),
    content: JSON.stringify({ version: 2, writerId: name, updatedAt: at, records }),
  });

beforeEach(async () => {
  vi.resetModules();
  const sync = await import("@/lib/cloudSync");
  await sync.signOutOfCloud();
  localStorage.clear();
  drive.clear();
  const { db } = await import("@/lib/db");
  await Promise.all([
    db.decisions.clear(),
    db.seoIssues.clear(),
    db.streamItems.clear(),
    db.watchTerms.clear(),
    db.websites.clear(),
    db.syncJournal.clear(),
    db.syncMeta.clear(),
    db.auditLog.clear(),
    db.validations.clear(),
  ]);
  vi.resetModules();
});

describe("a browser connected to an account before (MERGE-1)", () => {
  it("holds automatic passes until this page session has pulled the cloud copy", async () => {
    let sync = await import("@/lib/cloudSync");
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    expect(sync.cloudReadiness()).toEqual({ remembered: true, pulledThisSession: true });
    // Reopened the next day: the Google hour has run out, the account is remembered.
    localStorage.removeItem("mc_google_access_token_v1");
    vi.resetModules();
    sync = await import("@/lib/cloudSync");
    const { cloudAllowsAutoSweep } = await import("@/lib/signalSweep");
    expect(sync.getCloudStatus()).toBe("signed-out");
    expect(sync.cloudReadiness()).toEqual({ remembered: true, pulledThisSession: false });
    expect(
      cloudAllowsAutoSweep(sync.getCloudStatus(), sync.getLastCloudSync(), sync.cloudReadiness()),
    ).toBe(false);
    // The tap-to-reconnect pull completes: automatic passes may run again.
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    expect(
      cloudAllowsAutoSweep(sync.getCloudStatus(), sync.getLastCloudSync(), sync.cloudReadiness()),
    ).toBe(true);
  });
});

const mentionOf = (id: string, url: string, title: string, at: string) => ({
  id,
  kind: "mention",
  status: "active",
  title,
  url,
  source: "Blog",
  sourceId: "w",
  articleProof: verifiedBody("example.com"),
  verification: "exact-domain",
  discoveredAt: at,
  publishedAt: at,
  dateBasis: "published",
  createdAt: at,
});
const driveCopies = (recordKey: string) =>
  [...drive.values()]
    .map((file) => JSON.parse(file.content).records?.[recordKey]?.data)
    .filter(Boolean) as Record<string, unknown>[];

describe("background creates are fill-only (MERGE-1)", () => {
  it("keeps the cloud copy when nothing but the create happened here", async () => {
    const { resolvePendingChange } = await import("@/lib/cloudSyncProtocol");
    const remote = {
      data: { id: "d1", title: "x", status: "ignored", resolutionNote: "Spam" },
      deleted: false,
      updatedAt: "2026-11-10T09:00:00.000Z",
      revision: "phone",
    };
    const local = {
      data: { id: "d1", title: "x", status: "open" },
      deleted: false,
      updatedAt: "2026-11-20T09:00:00.000Z",
      revision: "here",
    };
    expect(resolvePendingChange(local, remote, { fields: [], seenRemote: false })).toEqual({
      record: remote,
      outcome: "remote",
    });
    // Not in the cloud yet: the create goes up whole.
    expect(resolvePendingChange(local, undefined, { fields: [], seenRemote: false }).outcome).toBe(
      "local",
    );
    // An edit made here after the create still applies its own fields.
    const edited = resolvePendingChange(
      { ...local, data: { ...local.data, severity: "high" } },
      remote,
      { fields: ["severity"], seenRemote: false },
    );
    expect(edited.record.data).toMatchObject({
      status: "ignored",
      resolutionNote: "Spam",
      severity: "high",
    });
  });

  it("a never-connected browser's new findings leave decisions made elsewhere alone on its first connect", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    const { runSignalSweep } = await import("@/lib/signalSweep");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const now = new Date().toISOString();
    await db.watchTerms.put({
      id: "w",
      term: "example.com",
      type: "domain",
      enabled: true,
      createdAt: now,
    } as never);
    await db.streamItems.bulkPut([
      mentionOf("m1", "https://blog.test/review", "Example.com reviewed", now),
      mentionOf("m2", "https://news.test/new", "Example.com in the news", now),
    ] as never);
    expect(sync.cloudReadiness().remembered).toBe(false);
    expect((await runSignalSweep({ force: true })).created).toBe(2);
    const decided = await stableBootstrapId("decision-v1", "mention|https://blog.test/review");
    const fresh = await stableBootstrapId("decision-v1", "mention|https://news.test/new");
    const old = "2026-11-10T09:00:00.000Z";
    otherDevice(
      "phone",
      {
        [`decisions::${decided}`]: {
          deleted: false,
          updatedAt: old,
          data: {
            id: decided,
            groupKey: "mention|https://blog.test/review",
            title: "Respond to mention: Example.com reviewed",
            context: "x",
            source: "mention",
            severity: "medium",
            status: "ignored",
            resolutionNote: "Spam blog, never respond",
            resolvedAt: old,
            linkedTaskId: "task-from-phone",
            occurrences: 3,
            regressions: 0,
            createdAt: "2026-11-01T09:00:00.000Z",
            updatedAt: old,
          },
        },
      },
      old,
    );
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
    const local = await db.decisions.get(decided);
    expect(local).toMatchObject({
      status: "ignored",
      resolutionNote: "Spam blog, never respond",
      resolvedAt: old,
      linkedTaskId: "task-from-phone",
    });
    for (const copy of driveCopies(`decisions::${decided}`))
      expect(copy).toMatchObject({
        status: "ignored",
        resolutionNote: "Spam blog, never respond",
        linkedTaskId: "task-from-phone",
      });
    // The finding the cloud did not have yet is uploaded whole.
    expect(driveCopies(`decisions::${fresh}`)).toEqual([
      expect.objectContaining({ status: "open", groupKey: "mention|https://news.test/new" }),
    ]);
  });

  it("a Worker site-health merge on a never-connected browser keeps an SEO issue ignored elsewhere", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const { applyCollectedResults } = await import("@/lib/backgroundJobs/applyCollected");
    const { nextSiteHealth } = await import("@/lib/backgroundJobs/siteHealth");
    const site = { id: "portfolio-site-gear", name: "Gear", url: "https://gear.test" };
    await db.websites.put({ ...site, status: "active" } as never);
    const probe = (at: string) =>
      ({
        url: site.url,
        ok: true,
        status: 200,
        server: "nginx",
        noindex: true,
        robots: { found: true, blocksAll: false, sitemapLinks: 1 },
        error: null,
        checkedAt: at,
      }) as never;
    const h1 = nextSiteHealth(
      site,
      probe("2026-11-26T03:17:00Z"),
      undefined,
      new Date("2026-11-26T03:17:00Z"),
    );
    const h2 = nextSiteHealth(
      site,
      probe("2026-11-26T03:32:00Z"),
      h1,
      new Date("2026-11-26T03:32:00Z"),
    );
    await applyCollectedResults({
      siteHealth: { at: h2.checkedAt, sites: { [site.id]: h2 } },
    } as never);
    const id = await stableBootstrapId("site-health-v1", `${site.id}|noindex`);
    expect((await db.seoIssues.get(id))?.status).toBe("open");
    const old = "2026-11-20T09:00:00.000Z";
    otherDevice(
      "desktop",
      {
        [`seoIssues::${id}`]: {
          deleted: false,
          updatedAt: old,
          data: {
            id,
            websiteId: site.id,
            title: "Homepage is set to noindex",
            category: "indexing",
            severity: "critical",
            status: "ignored",
            url: site.url,
            observedAt: old,
            source: "crawl",
            evidence: "staging copy, intentionally noindex",
            createdAt: old,
            updatedAt: old,
          },
        },
      },
      old,
    );
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
    expect(await db.seoIssues.get(id)).toMatchObject({
      status: "ignored",
      evidence: "staging copy, intentionally noindex",
    });
    for (const copy of driveCopies(`seoIssues::${id}`))
      expect(copy).toMatchObject({ status: "ignored" });
  });

  it("a review run on a reopened browser before it reconnects keeps the phone's decision", async () => {
    let sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const id = await stableBootstrapId("decision-v1", "mention|https://blog.test/review");
    const t = "2026-11-26T09:00:00.000Z";
    otherDevice(
      "phone",
      {
        [`decisions::${id}`]: {
          deleted: false,
          updatedAt: t,
          data: {
            id,
            groupKey: "mention|https://blog.test/review",
            title: "Respond to mention: Example.com reviewed",
            context: "x",
            source: "mention",
            severity: "medium",
            status: "ignored",
            resolutionNote: "Spam blog",
            resolvedAt: t,
            occurrences: 1,
            regressions: 0,
            createdAt: t,
            updatedAt: t,
          },
        },
      },
      t,
    );
    localStorage.removeItem("mc_google_access_token_v1");
    vi.resetModules();
    sync = await import("@/lib/cloudSync");
    const sweep = await import("@/lib/signalSweep");
    const now = new Date().toISOString();
    await db.watchTerms.put({
      id: "w",
      term: "example.com",
      type: "domain",
      enabled: true,
      createdAt: now,
    } as never);
    await db.streamItems.put(
      mentionOf("m1", "https://blog.test/review", "Example.com reviewed", now) as never,
    );
    // The owner presses Review on Findings before tapping to reconnect.
    expect((await sweep.runSignalSweep({ force: true })).created).toBe(1);
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
    expect(await db.decisions.get(id)).toMatchObject({
      status: "ignored",
      resolutionNote: "Spam blog",
    });
    for (const copy of driveCopies(`decisions::${id}`))
      expect(copy).toMatchObject({ status: "ignored" });
  });

  it("a create journaled inside a transaction stays fill-only when the database hook reports it later", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    await db.transaction("rw", db.decisions, async () => {
      await db.decisions.put({
        id: "d-tx",
        title: "x",
        context: "",
        source: "seo",
        severity: "low",
        status: "open",
        groupKey: "seo|tx",
        occurrences: 1,
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-20T00:00:00.000Z",
      });
      sync.markCloudRecordCreated("decisions", "d-tx");
    });
    await settle();
    expect(await db.syncJournal.get("decisions::d-tx")).toMatchObject({
      operation: "put",
      fields: [],
      createOnly: true,
    });
  });
});

// R3-1: automatic lifecycle writes (the sweep clearing or retiring a finding, the Worker merge
// resolving an issue) on a row the cloud has never received stay fill-only, like its create.
describe("background lifecycle writes before the first connect (R3-1)", () => {
  const ignoredOnPhone = (id: string, old: string) => ({
    [`decisions::${id}`]: {
      deleted: false,
      updatedAt: old,
      data: {
        id,
        groupKey: "mention|https://blog.test/review",
        title: "Respond to mention: Example.com reviewed",
        context: "x",
        source: "mention",
        severity: "medium",
        status: "ignored",
        resolutionNote: "Spam blog, never respond",
        resolvedAt: old,
        cooldownUntil: "2026-12-10",
        linkedTaskId: "task-from-phone",
        occurrences: 3,
        regressions: 0,
        createdAt: "2026-11-01T09:00:00.000Z",
        updatedAt: old,
      },
    },
  });

  async function watchExampleCom(now: string) {
    const { db } = await import("@/lib/db");
    await db.watchTerms.put({
      id: "w",
      term: "example.com",
      type: "domain",
      enabled: true,
      createdAt: now,
    } as never);
  }

  it("a finding whose mention vanished before the first connect keeps the phone's decision", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    const { runSignalSweep } = await import("@/lib/signalSweep");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const now = new Date().toISOString();
    await watchExampleCom(now);
    await db.streamItems.put(
      mentionOf("m1", "https://blog.test/review", "Example.com reviewed", now) as never,
    );
    expect((await runSignalSweep({ force: true })).created).toBe(1);
    // The mention is gone by the next pass, so the sweep clears the finding here.
    await db.streamItems.delete("m1");
    const later = await runSignalSweep({
      force: true,
      now: new Date(Date.now() + 26 * 3_600_000),
    });
    expect(later.cleared).toBe(1);
    await settle();
    const id = await stableBootstrapId("decision-v1", "mention|https://blog.test/review");
    expect((await db.decisions.get(id))?.status).toBe("cleared");
    expect(await db.syncJournal.get(`decisions::${id}`)).toMatchObject({
      createOnly: true,
      fields: [],
    });
    const old = "2026-11-10T09:00:00.000Z";
    otherDevice("phone", ignoredOnPhone(id, old), old);
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
    expect(await db.decisions.get(id)).toMatchObject({
      status: "ignored",
      resolutionNote: "Spam blog, never respond",
      cooldownUntil: "2026-12-10",
      linkedTaskId: "task-from-phone",
    });
    for (const copy of driveCopies(`decisions::${id}`))
      expect(copy).toMatchObject({
        status: "ignored",
        resolutionNote: "Spam blog, never respond",
        cooldownUntil: "2026-12-10",
      });
  });

  it("the cleared finding still goes up whole when the cloud has no copy", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    const { runSignalSweep } = await import("@/lib/signalSweep");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const now = new Date().toISOString();
    await watchExampleCom(now);
    await db.streamItems.put(
      mentionOf("m1", "https://blog.test/review", "Example.com reviewed", now) as never,
    );
    await runSignalSweep({ force: true });
    await db.streamItems.delete("m1");
    await runSignalSweep({ force: true, now: new Date(Date.now() + 26 * 3_600_000) });
    await settle();
    const id = await stableBootstrapId("decision-v1", "mention|https://blog.test/review");
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    expect(driveCopies(`decisions::${id}`)).toEqual([
      expect.objectContaining({
        status: "cleared",
        resolutionNote: expect.stringMatching(/^Cleared automatically/),
      }),
    ]);
  });

  it("an owner's decision made here before the first connect still syncs its fields", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    const { runSignalSweep } = await import("@/lib/signalSweep");
    const { ignoreDecision } = await import("@/lib/decisions");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const now = new Date().toISOString();
    await watchExampleCom(now);
    await db.streamItems.put(
      mentionOf("m1", "https://blog.test/review", "Example.com reviewed", now) as never,
    );
    await runSignalSweep({ force: true });
    const id = await stableBootstrapId("decision-v1", "mention|https://blog.test/review");
    await ignoreDecision((await db.decisions.get(id))!, "Not relevant to us");
    await settle();
    expect(await db.syncJournal.get(`decisions::${id}`)).toMatchObject({
      createOnly: true,
      fields: expect.arrayContaining(["status", "resolutionNote"]),
    });
    // Another device saw the same mention and left it open.
    const old = "2026-11-10T09:00:00.000Z";
    const open = ignoredOnPhone(id, old);
    Object.assign(open[`decisions::${id}`].data, {
      status: "open",
      resolutionNote: undefined,
      resolvedAt: undefined,
      cooldownUntil: undefined,
      linkedTaskId: undefined,
    });
    otherDevice("phone", JSON.parse(JSON.stringify(open)), old);
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
    expect(await db.decisions.get(id)).toMatchObject({
      status: "ignored",
      resolutionNote: "Not relevant to us",
    });
  });

  it("a Worker check that passes before the first connect keeps an SEO issue ignored elsewhere", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const { applyCollectedResults } = await import("@/lib/backgroundJobs/applyCollected");
    const { nextSiteHealth } = await import("@/lib/backgroundJobs/siteHealth");
    const site = { id: "portfolio-site-gear", name: "Gear", url: "https://gear.test" };
    await db.websites.put({ ...site, status: "active" } as never);
    const probe = (at: string, noindex: boolean) =>
      ({
        url: site.url,
        ok: true,
        status: 200,
        server: "nginx",
        noindex,
        robots: { found: true, blocksAll: false, sitemapLinks: 1 },
        error: null,
        checkedAt: at,
      }) as never;
    const h1 = nextSiteHealth(
      site,
      probe("2026-11-26T03:17:00Z", true),
      undefined,
      new Date("2026-11-26T03:17:00Z"),
    );
    const h2 = nextSiteHealth(
      site,
      probe("2026-11-26T03:32:00Z", true),
      h1,
      new Date("2026-11-26T03:32:00Z"),
    );
    await applyCollectedResults({
      siteHealth: { at: h2.checkedAt, sites: { [site.id]: h2 } },
    } as never);
    const h3 = nextSiteHealth(
      site,
      probe("2026-11-27T03:17:00Z", false),
      h2,
      new Date("2026-11-27T03:17:00Z"),
    );
    await applyCollectedResults({
      siteHealth: { at: h3.checkedAt, sites: { [site.id]: h3 } },
    } as never);
    const id = await stableBootstrapId("site-health-v1", `${site.id}|noindex`);
    expect((await db.seoIssues.get(id))?.status).toBe("resolved");
    await settle();
    expect(await db.syncJournal.get(`seoIssues::${id}`)).toMatchObject({
      createOnly: true,
      fields: [],
    });
    const old = "2026-11-20T09:00:00.000Z";
    otherDevice(
      "desktop",
      {
        [`seoIssues::${id}`]: {
          deleted: false,
          updatedAt: old,
          data: {
            id,
            websiteId: site.id,
            title: "Homepage is set to noindex",
            category: "indexing",
            severity: "critical",
            status: "ignored",
            url: site.url,
            observedAt: old,
            source: "crawl",
            evidence: "staging copy, intentionally noindex",
            createdAt: old,
            updatedAt: old,
          },
        },
      },
      old,
    );
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
    expect(await db.seoIssues.get(id)).toMatchObject({
      status: "ignored",
      evidence: "staging copy, intentionally noindex",
    });
    for (const copy of driveCopies(`seoIssues::${id}`))
      expect(copy).toMatchObject({
        status: "ignored",
        evidence: "staging copy, intentionally noindex",
      });
  });
});

// R3-2: the check that a completed fix worked has an id that names it (finding and task), so
// the same check made on two devices is one record. Its create is fill-only too, and so is the
// sweep settling it before this browser first syncs.
describe("finding validations before the first connect (R3-2)", () => {
  const finding = (status: string) =>
    ({
      id: "d-seo",
      groupKey: "seo|site-a|indexing|homepage noindex",
      title: "Homepage noindex",
      context: "x",
      source: "seo",
      severity: "critical",
      status,
      websiteId: "site-a",
      linkedTaskId: "task-fix",
      occurrences: 1,
      regressions: 0,
      createdAt: "2026-11-01T09:00:00.000Z",
      updatedAt: "2026-11-01T09:00:00.000Z",
    }) as never;
  const doneTask = (daysAgo: number) =>
    new Map([
      [
        "task-fix",
        {
          id: "task-fix",
          title: "Fix noindex",
          status: "done",
          completedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
        } as never,
      ],
    ]);
  const failedOnPhone = (id: string, old: string) => ({
    [`validations::${id}`]: {
      deleted: false,
      updatedAt: old,
      data: {
        id,
        title: "Check the fix: Homepage noindex",
        entityId: "site-a",
        actionId: "task-fix",
        section: "seo",
        status: "failed",
        result: "Did not work",
        validatedAt: old,
        startedAt: old,
        reviewAt: "2026-11-20",
        source: "findings",
        createdAt: old,
        updatedAt: old,
      },
    },
  });

  async function connectWith(id: string) {
    const sync = await import("@/lib/cloudSync");
    const old = new Date(Date.now() - 3_600_000).toISOString();
    otherDevice("phone", failedOnPhone(id, old), old);
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
  }

  it("a new check keeps the result the owner gave it on another device", async () => {
    const { db } = await import("@/lib/db");
    const { settleFindingValidations } = await import("@/lib/validations");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    const checks = await settleFindingValidations({
      decisions: [finding("acted")],
      tasks: doneTask(2),
    });
    expect(checks.created).toBe(1);
    const id = await stableBootstrapId(
      "validation-v1",
      "seo|site-a|indexing|homepage noindex|task-fix",
    );
    expect((await db.validations.get(id))?.status).toBe("validating");
    await connectWith(id);
    expect(await db.validations.get(id)).toMatchObject({
      status: "failed",
      result: "Did not work",
    });
    for (const copy of driveCopies(`validations::${id}`))
      expect(copy).toMatchObject({ status: "failed", result: "Did not work" });
  });

  it("a check the sweep settles before the first connect keeps the owner's result too", async () => {
    const { db } = await import("@/lib/db");
    const { settleFindingValidations } = await import("@/lib/validations");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    // The fix was finished long enough ago to judge now, and the finding has cleared.
    const checks = await settleFindingValidations({
      decisions: [finding("cleared")],
      tasks: doneTask(20),
    });
    expect(checks).toMatchObject({ created: 1, passed: 1 });
    const id = await stableBootstrapId(
      "validation-v1",
      "seo|site-a|indexing|homepage noindex|task-fix",
    );
    await connectWith(id);
    expect(await db.validations.get(id)).toMatchObject({
      status: "failed",
      result: "Did not work",
    });
    for (const copy of driveCopies(`validations::${id}`))
      expect(copy).toMatchObject({ status: "failed", result: "Did not work" });
  });

  it("the owner's own verdict on the new check still syncs", async () => {
    const { db } = await import("@/lib/db");
    const { settleFindingValidations, setValidationResult } = await import("@/lib/validations");
    const { stableBootstrapId } = await import("@/lib/bootstrapIdentity");
    await settleFindingValidations({ decisions: [finding("acted")], tasks: doneTask(2) });
    const id = await stableBootstrapId(
      "validation-v1",
      "seo|site-a|indexing|homepage noindex|task-fix",
    );
    await setValidationResult(id, "passed", "Verified from Daily Home");
    await settle();
    await connectWith(id);
    expect(await db.validations.get(id)).toMatchObject({
      status: "passed",
      result: "Verified from Daily Home",
    });
  });
});

describe("collected stories and mentions before the first connect", () => {
  it("a mention collected here keeps the archive decision made on another device", async () => {
    const sync = await import("@/lib/cloudSync");
    const { db } = await import("@/lib/db");
    const { persistCollectedItems } = await import("@/lib/controlCenter");
    const now = new Date().toISOString();
    await db.watchTerms.put({ id: "w", term: "example.com", type: "domain", enabled: true, createdAt: now } as never);
    const item = (url: string, title: string) => ({
      title, url, source: "Blog", sourceId: "w", matchedTerm: "example.com",
      publishedAt: now, dateBasis: "published", score: 50, verification: "exact-domain", confidence: "high",
    });
    expect(await persistCollectedItems("mention", [
      item("https://blog.test/review", "Example.com reviewed"),
      item("https://news.test/new", "Example.com in the news"),
    ] as never)).toBe(2);
    const rows = await db.streamItems.toArray();
    const archivedThere = rows.find((row) => row.url === "https://blog.test/review")!;
    const fresh = rows.find((row) => row.url === "https://news.test/new")!;
    const old = "2026-11-10T09:00:00.000Z";
    otherDevice(
      "phone",
      { [`streamItems::${archivedThere.id}`]: { deleted: false, updatedAt: old, data: { ...archivedThere, status: "archived", read: true } } },
      old,
    );
    signIn();
    await settle();
    expect((await sync.flushCloudChanges()).ok).toBe(true);
    await settle();
    expect(await db.streamItems.get(archivedThere.id)).toMatchObject({ status: "archived", read: true });
    for (const copy of driveCopies(`streamItems::${archivedThere.id}`)) expect(copy).toMatchObject({ status: "archived" });
    // A mention the cloud did not have yet still goes up whole.
    expect(driveCopies(`streamItems::${fresh.id}`)).toEqual([
      expect.objectContaining({ status: "active", url: "https://news.test/new" }),
    ]);
  });
});
