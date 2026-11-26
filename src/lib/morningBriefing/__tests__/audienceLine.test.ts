import { describe, expect, it } from "vitest";
import { audienceWeek, buildMorningBriefing, sourceFromBackupRecords } from "../model";

const NOW = Date.parse("2026-11-26T05:05:00Z");
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();

const account = { id: "acc-1", platform: "instagram", handle: "gearuptofit", label: "GearUpToFit" };
const reading = (
  id: string,
  daysAgo: number,
  followers: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  accountId: "acc-1",
  capturedAt: at(daysAgo),
  followers,
  status: "ok",
  method: "official-api",
  provider: "Instagram Graph API",
  providerAccountId: "17841400000000000",
  identityVerified: true,
  metricSemantics: "exact",
  ...extra,
});

describe("morning email audience line (IN-7)", () => {
  it("reports the like-for-like change against a reading about a week older", () => {
    const moves = audienceWeek([account], [reading("r0", 8, 1000), reading("r1", 0.2, 1240)], NOW);
    expect(moves).toEqual([{ label: "GearUpToFit (instagram)", delta: 240, approximate: false }]);
  });

  it("ignores readings that are not identity-verified", () => {
    const moves = audienceWeek(
      [account],
      [
        reading("r0", 8, 1000, { identityVerified: false }),
        reading("r1", 0.2, 1240, { identityVerified: false }),
      ],
      NOW,
    );
    expect(moves).toEqual([]);
  });

  it("never compares across providers or metric definitions", () => {
    const moves = audienceWeek(
      [account],
      [
        reading("r0", 8, 1000, { provider: "Public page", method: "public-page" }),
        reading("r1", 0.2, 1240),
      ],
      NOW,
    );
    expect(moves).toEqual([]);
  });

  it("leaves out a profile whose latest reading is stale or has no week-old baseline", () => {
    expect(audienceWeek([account], [reading("r0", 12, 1000), reading("r1", 4, 1240)], NOW)).toEqual(
      [],
    );
    expect(
      audienceWeek([account], [reading("r0", 2, 1000), reading("r1", 0.2, 1240)], NOW),
    ).toEqual([]);
  });

  it("shows a rounded YouTube change only when it is larger than the rounding", () => {
    const yt = (id: string, daysAgo: number, followers: number) =>
      reading(id, daysAgo, followers, {
        provider: "YouTube Data API",
        providerAccountId: "UC123",
        metricSemantics: "rounded",
      });
    // Same rounded value: the true change could be anything from -99 to +99.
    expect(audienceWeek([account], [yt("r0", 7, 12_300), yt("r1", 0.2, 12_300)], NOW)).toEqual([]);
    // 12,300 -> 12,400 proves growth of 1-199, shown as approximate.
    expect(audienceWeek([account], [yt("r0", 7, 12_300), yt("r1", 0.2, 12_400)], NOW)).toEqual([
      { label: "GearUpToFit (instagram)", delta: 100, approximate: true },
    ]);
  });

  it("counts two tracked profiles of one provider account once", () => {
    const twin = { ...account, id: "acc-2", label: "GearUpToFit (old URL)" };
    const moves = audienceWeek(
      [account, twin],
      [
        reading("r0", 8, 1000),
        reading("r1", 0.2, 1240),
        reading("t0", 8, 1000, { accountId: "acc-2" }),
        reading("t1", 0.2, 1240, { accountId: "acc-2" }),
      ],
      NOW,
    );
    expect(moves).toHaveLength(1);
  });

  it("counts profiles on different platforms that share a handle separately (MI-4, AUD-3)", () => {
    // The public-page fallback reports the same provider name and handle for Instagram and TikTok.
    const publicPage = (id: string, accountId: string, daysAgo: number, followers: number) =>
      reading(id, daysAgo, followers, {
        accountId,
        method: "public-page",
        provider: "Identity-bound public profile JSON",
        providerAccountId: undefined,
        verifiedHandle: "gearuptofit",
      });
    const moves = audienceWeek(
      [
        { id: "tt", platform: "tiktok", handle: "gearuptofit", label: "GearUpToFit TikTok" },
        { id: "ig", platform: "instagram", handle: "gearuptofit", label: "GearUpToFit" },
      ],
      [
        publicPage("t0", "tt", 8, 5000),
        publicPage("t1", "tt", 0.2, 5300),
        publicPage("i0", "ig", 8, 2000),
        publicPage("i1", "ig", 0.2, 2100),
      ],
      NOW,
    );
    expect(moves).toEqual([
      { label: "GearUpToFit TikTok (tiktok)", delta: 300, approximate: false },
      { label: "GearUpToFit (instagram)", delta: 100, approximate: false },
    ]);
  });

  it("still counts two same-platform URLs of one public-page profile once", () => {
    const publicPage = (id: string, accountId: string, daysAgo: number, followers: number) =>
      reading(id, daysAgo, followers, {
        accountId,
        method: "public-page",
        provider: "Identity-bound public profile JSON",
        providerAccountId: undefined,
        verifiedHandle: "GearUpToFit",
      });
    const twin = { ...account, id: "acc-2", label: "GearUpToFit (old URL)" };
    const moves = audienceWeek(
      [account, twin],
      [
        publicPage("r0", "acc-1", 8, 1000),
        publicPage("r1", "acc-1", 0.2, 1240),
        publicPage("t0", "acc-2", 8, 1000),
        publicPage("t1", "acc-2", 0.2, 1240),
      ],
      NOW,
    );
    expect(moves).toHaveLength(1);
  });

  it("puts the change in the email's watch list from the Drive backup rows", () => {
    const source = sourceFromBackupRecords({
      "audienceAccounts::acc-1": { deleted: false, data: account },
      "audienceReadings::r0": { deleted: false, data: reading("r0", 8, 1000) },
      "audienceReadings::r1": { deleted: false, data: reading("r1", 0.2, 1240) },
    });
    const briefing = buildMorningBriefing(source, {
      now: new Date(NOW),
      timeZone: "Europe/Athens",
    });
    expect(briefing.watch).toContainEqual({
      label: "Audience: +240 followers vs a week ago",
      detail: "GearUpToFit (instagram) +240",
      tone: "blue",
    });
  });
});
