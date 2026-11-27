import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  briefingStatus, deliverAuto, runSenderTick, saveAppPassword, senderHealth,
} from "@/lib/morningBriefing.server";
import worker from "../../../../workers/morning-briefing-cron/src/index";
import { SITE_SECRET, briefingEnv, fakeGmail, memoryKv } from "./kvTestKit";

// OPS-1: the only unattended output must prove it ran, and say why when it did not.
const OWNER = "papalexios@gmail.com";
const at = (iso: string) => new Date(iso);
const athens0702 = at("2026-11-16T05:02:00Z"); // 07:02 in Athens: the email is due
const athens0302 = at("2026-11-16T01:02:00Z"); // 03:02 in Athens: too early

async function siteWithEmail() {
  const kv = memoryKv();
  const site = briefingEnv(kv);
  await saveAppPassword(site, OWNER, "abcdefghijklmnop", fakeGmail([]));
  return { kv, site };
}

describe("a Worker that cannot open the saved Gmail password (OPS-1)", () => {
  it("fails with secret_mismatch when its DIGEST_CRON_SECRET differs from the site's, and the site says why", async () => {
    const { kv, site } = await siteWithEmail();
    const other = briefingEnv(kv, "d".repeat(32));
    await expect(deliverAuto(other, { now: athens0702 })).rejects.toMatchObject({ code: "secret_mismatch" });
    const status = await briefingStatus(site, athens0702);
    expect(status.lastError).toMatch(/DIGEST_CRON_SECRET/);
    expect(status.lastAttemptAt).toBe(athens0702.toISOString());
  });

  it("fails with worker-missing-secret when the Worker has no DIGEST_CRON_SECRET at all", async () => {
    const { kv, site } = await siteWithEmail();
    await expect(deliverAuto(briefingEnv(kv, ""), { now: athens0302 })).rejects.toMatchObject({ code: "worker-missing-secret" });
    expect((await briefingStatus(site, athens0302)).lastError).toMatch(/DIGEST_CRON_SECRET/);
  });

  it("clears the secret error once the Worker's secret matches again", async () => {
    const { kv, site } = await siteWithEmail();
    await deliverAuto(briefingEnv(kv, "d".repeat(32)), { now: athens0302 }).catch(() => undefined);
    await runSenderTick(site, { now: at("2026-11-16T02:02:00Z"), build: "abc1234" });
    expect((await briefingStatus(site, at("2026-11-16T02:10:00Z"))).lastError).toBeNull();
  });
});

describe("sender heartbeat (OPS-1)", () => {
  it("records a non-secret heartbeat on every run, even when nothing is due", async () => {
    const { kv, site } = await siteWithEmail();
    const result = await runSenderTick(site, { now: athens0302, build: "abc1234" });
    expect(result).toMatchObject({ ok: true, sent: false, reason: "too-early" });
    const raw = kv.map.get("sender-heartbeat:v1") ?? "";
    expect(JSON.parse(raw)).toMatchObject({ at: athens0302.toISOString(), build: "abc1234", reason: "too-early", sent: false, error: null });
    expect(raw).not.toContain("abcdefghijklmnop");
    const status = await briefingStatus(site, at("2026-11-16T01:30:00Z"));
    expect(status.senderHealthy).toBe(true);
    expect(status.heartbeat).toMatchObject({ at: athens0302.toISOString(), build: "abc1234" });
  });

  it("reports a failed run as not ok, with the reason, and still records the heartbeat", async () => {
    const { kv } = await siteWithEmail();
    const result = await runSenderTick(briefingEnv(kv, "d".repeat(32)), { now: athens0702, build: "abc1234" });
    expect(result).toMatchObject({ ok: false, sent: false, reason: "secret_mismatch" });
    expect(JSON.parse(kv.map.get("sender-heartbeat:v1") ?? "{}")).toMatchObject({ reason: "secret_mismatch", sent: false });
  });

  it("is not a quiet 'On' when the sender has never checked in", async () => {
    const { site } = await siteWithEmail();
    const status = await briefingStatus(site, at("2026-11-19T10:00:00Z"));
    expect(status.enabled).toBe(true);
    expect(status.senderHealthy).toBe(false);
    expect(status.heartbeat).toBeNull();
    expect(status.lastError).toMatch(/never checked in/i);
    expect(status).toHaveProperty("lastAttemptAt", null);
  });

  it("says how long ago a silent sender last checked in", async () => {
    const { site } = await siteWithEmail();
    await runSenderTick(site, { now: athens0302, build: "abc1234" });
    const status = await briefingStatus(site, at("2026-11-16T07:30:00Z"));
    expect(status.senderHealthy).toBe(false);
    expect(status.lastError).toMatch(/not checked in since/i);
  });

  it("tells sent, failed and pending days apart", async () => {
    const { kv, site } = await siteWithEmail();
    expect((await briefingStatus(site, athens0302)).todayOutcome).toBe("pending");
    await runSenderTick(site, { now: athens0702, build: "abc1234" }).catch(() => undefined);
    // The fake Gmail is not wired into the tick, so this send fails on the network.
    expect((await briefingStatus(site, at("2026-11-16T05:10:00Z"))).todayOutcome).toBe("failed");
    const ok = await runSenderTick(site, { now: at("2026-11-16T06:02:00Z"), build: "abc1234", connect: fakeGmail([]) });
    expect(ok).toMatchObject({ ok: true, sent: true });
    expect((await briefingStatus(site, at("2026-11-16T06:10:00Z"))).todayOutcome).toBe("sent");
    expect(kv.map.has("sender-heartbeat:v1")).toBe(true);
  });

  it("serves the heartbeat to Today through an owner-gated health action", async () => {
    const { site } = await siteWithEmail();
    await runSenderTick(site, { now: athens0302, build: "abc1234" });
    const health = await senderHealth(site, at("2026-11-16T01:20:00Z"));
    expect(health).toMatchObject({ ok: true, senderHealthy: true, problem: null, heartbeat: { build: "abc1234" } });
    const later = await senderHealth(site, at("2026-11-17T01:20:00Z"));
    expect(later.senderHealthy).toBe(false);
    expect(later.problem).toMatch(/not checked in since/i);
    const route = readFileSync(resolve(import.meta.dirname, "../../../routes/api/public/morning-briefing.ts"), "utf8");
    const health_ = route.slice(route.indexOf('action === "health"'));
    expect(health_.indexOf("requireCloudflareViewer")).toBeGreaterThan(-1);
    expect(health_.indexOf("requireCloudflareViewer")).toBeLessThan(health_.indexOf("senderHealth"));
  });
});

describe("the Worker's scheduled run (OPS-1)", () => {
  function run(env: Record<string, unknown>, scheduledTime: Date) {
    const pending: Promise<unknown>[] = [];
    const handled = worker.scheduled({ scheduledTime: scheduledTime.getTime(), cron: "2,17,32,47 * * * *" }, env as never, { waitUntil: (p) => { pending.push(p); } });
    // The handler itself rejects too (that is what marks the cron run failed); waitUntil gets the same run.
    return Promise.all([handled, ...pending]);
  }

  it("fails, so Cloudflare's cron history shows it, when the scheduler secret does not match", async () => {
    const { kv } = await siteWithEmail();
    await expect(run({ MC_BRIEFING_KV: kv, DIGEST_CRON_SECRET: "d".repeat(32), BUILD_SHA: "abc1234" }, athens0702)).rejects.toThrow(/DIGEST_CRON_SECRET/);
  });

  it("fails when the Worker has no scheduler secret, and still checks in", async () => {
    const { kv } = await siteWithEmail();
    await expect(run({ MC_BRIEFING_KV: kv, BUILD_SHA: "abc1234" }, athens0302)).rejects.toThrow(/DIGEST_CRON_SECRET/);
    expect(JSON.parse(kv.map.get("sender-heartbeat:v1") ?? "{}")).toMatchObject({ reason: "worker-missing-secret", build: "abc1234" });
  });

  it("succeeds quietly when nothing is due", async () => {
    const { kv } = await siteWithEmail();
    await expect(run({ MC_BRIEFING_KV: kv, DIGEST_CRON_SECRET: SITE_SECRET, BUILD_SHA: "abc1234" }, athens0302)).resolves.toBeDefined();
    expect(JSON.parse(kv.map.get("sender-heartbeat:v1") ?? "{}")).toMatchObject({ reason: "too-early", at: athens0302.toISOString() });
  });
});
