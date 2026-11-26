import { describe, expect, it } from "vitest";
import type { AudienceAccount, AudienceReading } from "../db";
import { audienceMeasurementSummary, profileUrlChange } from "../audienceMeasurements";
import { audienceWeek } from "../morningBriefing/model";

/**
 * E2E-3: after the profile URL is changed to another account, the card and the morning email
 * must not show the previous account's followers, change or trend under the new handle.
 */
const NOW = Date.parse("2026-11-26T05:05:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const github = (
  id: string,
  msAgo: number,
  followers: number,
  who: "octocat" | "torvalds",
): AudienceReading =>
  ({
    id,
    accountId: "gh",
    capturedAt: at(msAgo),
    followers,
    status: "ok",
    method: "official-api",
    provider: "GitHub REST API",
    providerAccountId: who === "octocat" ? "583231" : "1024025",
    verifiedHandle: who,
    identityVerified: true,
    metricSemantics: "exact",
    approximate: false,
    confidence: "high",
  }) as AudienceReading;

const octocat = [
  github("o8", 8 * DAY, 21_000, "octocat"),
  github("o2", 2 * DAY, 21_180, "octocat"),
  github("o1", 1 * DAY, 21_200, "octocat"),
];
const original: AudienceAccount = {
  id: "gh",
  platform: "github",
  handle: "octocat",
  url: "https://github.com/octocat",
  createdAt: at(30 * DAY),
  lastStatus: "ok",
};

describe("a changed profile URL starts a new measurement series (E2E-3)", () => {
  const edited = {
    ...original,
    ...profileUrlChange(
      original,
      { url: "https://github.com/torvalds", handle: "torvalds" },
      at(HOUR),
    ),
  };

  it("records an identity boundary only when the URL or handle really changes", () => {
    expect(edited).toMatchObject({
      url: "https://github.com/torvalds",
      handle: "torvalds",
      identityChangedAt: at(HOUR),
    });
    expect(edited.lastStatus).toBeUndefined();
    expect(
      profileUrlChange(original, { url: original.url, handle: original.handle }, at(HOUR)),
    ).toEqual({});
  });

  it("shows no measurement for the new URL until it is measured", () => {
    const summary = audienceMeasurementSummary(octocat, edited, NOW);
    expect(summary.latest).toBeUndefined();
    expect(summary.series).toEqual([]);
    expect(summary.delta).toBeNull();
    expect(summary.setAside).toBe(3);
  });

  it("starts the new account's own series once it is measured", () => {
    const summary = audienceMeasurementSummary(
      [...octocat, github("t0", 10 * 60_000, 230_000, "torvalds")],
      edited,
      NOW,
    );
    expect(summary.latest?.verifiedHandle).toBe("torvalds");
    expect(summary.series.map((r) => r.id)).toEqual(["t0"]);
    expect(summary.delta).toBeNull();
  });

  it("keeps the history when the new URL turns out to be the same account", () => {
    const sameAccount = {
      ...original,
      ...profileUrlChange(
        original,
        { url: "https://github.com/OctoCat", handle: "OctoCat" },
        at(HOUR),
      ),
    };
    const readings = [...octocat, github("o0", 10 * 60_000, 21_240, "octocat")];
    const summary = audienceMeasurementSummary(readings, sameAccount, NOW);
    expect(summary.series.map((r) => r.id)).toEqual(["o8", "o2", "o1", "o0"]);
    expect(summary.delta).toBe(40);
    expect(summary.setAside).toBe(0);
  });

  it("leaves the previous account's growth out of the morning email", () => {
    const readings = [
      github("o8", 8 * DAY, 21_000, "octocat"),
      github("o0", 0.2 * DAY, 21_200, "octocat"),
    ];
    expect(audienceWeek([original as never], readings as never, NOW)).toHaveLength(1);
    expect(audienceWeek([edited as never], readings as never, NOW)).toEqual([]);
  });
});
