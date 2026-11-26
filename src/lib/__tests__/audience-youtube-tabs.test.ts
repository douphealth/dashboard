import { describe, expect, it } from "vitest";
import { audienceProfile, audienceProfileKey, validateProfileUrl } from "../audienceEvidence";

describe("YouTube channel tabs in pasted URLs (AU-8)", () => {
  it.each(["videos", "featured", "shorts", "streams", "playlists", "community", "about"])(
    "accepts /@handle/%s and saves the channel URL",
    (tab) => {
      const input = `https://www.youtube.com/@BrandName/${tab}`;
      expect(audienceProfile("youtube", input)).toMatchObject({
        handle: "BrandName",
        url: "https://www.youtube.com/@BrandName",
      });
      // The identity key is the same as for the bare channel URL.
      expect(audienceProfileKey("youtube", input)).toBe(
        audienceProfileKey("youtube", "https://www.youtube.com/@BrandName"),
      );
      const check = validateProfileUrl("youtube", `youtube.com/@BrandName/${tab}`, []);
      expect(check.ok && check.url).toBe("https://youtube.com/@BrandName");
    },
  );

  it("drops a tab after a /channel/UC... URL too", () => {
    const id = "UCabcdefghijklmnopqrstuv";
    expect(
      audienceProfile("youtube", `https://www.youtube.com/channel/${id}/videos`),
    ).toMatchObject({
      channelId: id,
      url: `https://www.youtube.com/channel/${id}`,
    });
  });

  it("keeps the saved URL unchanged for an already clean channel URL", () => {
    expect(audienceProfile("youtube", "https://www.youtube.com/@BrandName").url).toBe(
      "https://www.youtube.com/@BrandName",
    );
  });
});
