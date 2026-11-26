import { describe, expect, it } from "vitest";
import { monitoredStoryKeys, researchKeptState } from "../researchStories";

// E2E-6: a Research result the owner saved stays marked "Kept in Monitor" after
// leaving and reopening Trends, because the state comes from the saved stories.

const rows = [
  { url: "https://searchengineland.com/core-update-123?utm_source=rss", status: "active" as const },
  { url: "https://archived.example/old-story", status: "archived" as const },
  // A synced row without a status counts as active, as everywhere in Trends.
  { url: "https://nostatus.example/story" },
];

describe("research results remember what was kept", () => {
  const monitored = monitoredStoryKeys(rows);
  const none = new Set<string>();

  it("marks a result already in Monitor as saved, whatever tracking parameters it carries", () => {
    expect(researchKeptState({ url: "https://searchengineland.com/core-update-123/" }, none, monitored)).toBe("saved");
    expect(researchKeptState({ url: "https://nostatus.example/story" }, none, monitored)).toBe("saved");
  });

  it("lets an archived story be saved again (saving restores it)", () => {
    expect(researchKeptState({ url: "https://archived.example/old-story" }, none, monitored)).toBeUndefined();
  });

  it("keeps a capture made in this session", () => {
    const captured = new Set(["https://searchengineland.com/core-update-123"]);
    expect(
      researchKeptState({ url: "https://searchengineland.com/core-update-123" }, captured, monitored),
    ).toBe("captured");
  });

  it("leaves results that were never kept untouched", () => {
    expect(researchKeptState({ url: "https://new.example/story" }, none, monitored)).toBeUndefined();
  });
});
