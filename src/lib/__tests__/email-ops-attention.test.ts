// OPS-3: failures of Mentions, the email's data copy and the morning email sender reach Today's
// attention list and the Reliability panel. Page-driven sources are never raised for their age.
import { describe, expect, it } from "vitest";
import type { SyncHealth } from "@/lib/db";
import { SYNC_SOURCES } from "@/lib/reliability";
import { buildAttention } from "@/lib/whyNow";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const row = (id: string, status: SyncHealth["status"], lastSuccessAt?: string, error?: string): SyncHealth => ({ id, label: id, status, lastSuccessAt, error });

describe("collector failures on Today (OPS-3)", () => {
  it("lists Mentions, the email snapshot and the morning email in the Reliability sources", () => {
    expect(SYNC_SOURCES.map((s) => s.id)).toEqual(expect.arrayContaining(["mentions", "briefing-snapshot", "email-sender"]));
  });

  it("raises failing Mentions, a failing email snapshot and a failing sender", () => {
    const attention = buildAttention({
      work: [], decisions: [], payments: [],
      health: [
        row("mentions", "error", daysAgo(4), "Provider refused the request"),
        row("briefing-snapshot", "error", daysAgo(2), "Refreshing the email's data copy needs a Google sign-in or the owner passcode on this device."),
        row("email-sender", "error", daysAgo(1), "The email sender has never checked in."),
        row("cloudflare", "ok", daysAgo(9)),
        row("vercel", "ok", daysAgo(9)),
      ],
    });
    const ids = attention.map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(["attn:sync:mentions", "attn:sync:briefing-snapshot", "attn:sync:email-sender"]));
    expect(attention.find((a) => a.id === "attn:sync:mentions")).toMatchObject({ severity: "critical", title: "Mentions is failing", detail: "Provider refused the request" });
    // Pages that refresh only when visited are not "stale" just because they were not opened.
    expect(ids).not.toContain("attn:sync:cloudflare");
    expect(ids).not.toContain("attn:sync:vercel");
  });

  it("warns when the email snapshot has not refreshed for more than a day", () => {
    const attention = buildAttention({ work: [], decisions: [], payments: [], health: [row("briefing-snapshot", "ok", daysAgo(2))] });
    expect(attention.find((a) => a.id === "attn:sync:briefing-snapshot")).toMatchObject({ severity: "warning", title: "Email snapshot data is stale" });
  });
});
