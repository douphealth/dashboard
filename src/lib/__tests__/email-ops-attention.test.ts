// OPS-3: failures of Mentions, the email's data copy and the morning email sender reach Today
// and the morning email. The Reliability panel lists them, and the automatic signal sweep turns
// a failing row into a finding (findings show on Today and in the email). Pages that refresh only
// when visited are never raised for their age.
import { describe, expect, it } from "vitest";
import type { SyncHealth } from "@/lib/db";
import { SYNC_SOURCES } from "@/lib/reliability";
import { observeFindings } from "@/lib/decisions";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const row = (id: string, status: SyncHealth["status"], lastSuccessAt?: string, error?: string) =>
  ({ id, label: id, status, lastSuccessAt, error }) as SyncHealth;

describe("collector failures reach Today and the email (OPS-3)", () => {
  it("lists Mentions, the email snapshot and the morning email in the Reliability sources", () => {
    expect(SYNC_SOURCES.map((s) => s.id)).toEqual(
      expect.arrayContaining(["mentions", "briefing-snapshot", "email-sender"]),
    );
  });

  it("raises a finding for failing Mentions, a failing email snapshot and a failing sender", () => {
    const { observations } = observeFindings({
      deviceId: "device-1",
      health: [
        row("mentions", "error", daysAgo(4), "Provider refused the request"),
        row(
          "briefing-snapshot",
          "error",
          daysAgo(2),
          "Refreshing the email's data copy needs a Google sign-in or the owner passcode on this device.",
        ),
        row("email-sender", "error", daysAgo(1), "The email sender has never checked in."),
        row("cloudflare", "ok", daysAgo(9)),
        row("vercel", "ok", daysAgo(9)),
      ],
    });
    const keys = observations.map((o) => o.groupKey);
    // The sender is shared by every device: one finding, matched with copies once saved per device (BR-1).
    expect(keys).toEqual(
      expect.arrayContaining([
        "sync|device-1|mentions",
        "sync|device-1|briefing-snapshot",
        "sync|email-sender",
      ]),
    );
    expect(observations.find((o) => o.groupKey === "sync|email-sender")?.aliasKeys).toEqual([
      "sync|device-1|email-sender",
    ]);
    expect(observations.find((o) => o.groupKey === "sync|device-1|mentions")).toMatchObject({
      severity: "high",
      title: "mentions is failing to sync",
    });
    expect(observations.find((o) => o.groupKey === "sync|device-1|mentions")?.context).toContain(
      "Provider refused the request",
    );
    // Pages that refresh only when visited are not raised just because they were not opened.
    expect(keys.some((k) => k.endsWith("|cloudflare") || k.endsWith("|vercel"))).toBe(false);
  });
});
