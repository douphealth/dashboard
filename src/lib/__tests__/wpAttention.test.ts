import { describe, expect, it } from "vitest";
import { wpAttention } from "@/lib/wpAttention";

const NOW = Date.parse("2026-11-20T00:00:00Z");
describe("wpAttention", () => {
  it("flags unreachable sites and http addresses", () => {
    const t = wpAttention({ reachable: false, protocol: "http", hasCredentials: true }, NOW).map((x) => x.tone);
    expect(t).toEqual(["bad", "bad"]);
  });
  it("reports stale content after 90 days without a post", () => {
    const items = wpAttention({ hasCredentials: true, latestPost: "2026-07-01T00:00:00Z" }, NOW);
    expect(items.some((x) => x.text.includes("142 days"))).toBe(true);
  });
  it("does not treat an unread count as zero or as a problem", () => {
    expect(wpAttention({ hasCredentials: true, pendingComments: null, pluginUpdates: null }, NOW)).toEqual([]);
  });
  it("counts pending comments and plugin updates", () => {
    const items = wpAttention({ hasCredentials: true, pendingComments: 4, pluginUpdates: 2 }, NOW);
    expect(items.map((x) => x.text)).toEqual(["2 plugin update(s) available.", "4 comment(s) waiting for moderation."]);
  });
});
