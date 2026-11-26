import { afterEach, describe, expect, it, vi } from "vitest";
import {
  audienceProfile,
  audienceProfileKey,
  detectAudiencePlatform,
  validateProfileUrl,
} from "../audienceEvidence";
import { sameProviderAccounts } from "../audienceMeasurements";
import { readAudience } from "../audienceProviders.server";
import type { AudienceReading } from "../db";

afterEach(() => vi.unstubAllGlobals());

describe("common profile URL shapes are accepted (AU-8)", () => {
  it.each([
    ["x", "https://mobile.twitter.com/target", "target"],
    ["x", "https://x.com/target/with_replies", "target"],
    ["linkedin", "https://uk.linkedin.com/company/acme", "acme"],
    ["linkedin", "https://www.linkedin.com/company/acme/about/", "acme"],
    ["linkedin", "https://www.linkedin.com/showcase/acme-labs/", "acme-labs"],
    ["facebook", "https://web.facebook.com/brandpage", "brandpage"],
    ["facebook", "https://www.facebook.com/people/Brand-Name/100012345678901/", "100012345678901"],
    ["instagram", "https://www.instagram.com/brand/reels/", "brand"],
    ["youtube", "https://www.youtube.com/user/LegacyName", "LegacyName"],
  ])("%s %s", (platform, url, handle) => {
    expect(audienceProfile(platform, url).handle).toBe(handle);
  });

  it("drops a profile tab from the saved URL so it opens the profile", () => {
    expect(audienceProfile("linkedin", "https://www.linkedin.com/company/acme/about/").url).toBe(
      "https://www.linkedin.com/company/acme",
    );
    expect(audienceProfile("instagram", "https://instagram.com/brand/").url).toBe(
      "https://instagram.com/brand/",
    );
  });

  it("explains that YouTube custom URLs need the @handle URL", () => {
    expect(() => audienceProfile("youtube", "https://youtube.com/c/BrandName")).toThrow(/@handle/);
    expect(() => audienceProfile("youtube", "https://youtube.com/BrandName")).toThrow(/@handle/);
    expect(() => audienceProfile("youtube", "https://youtube.com/watch?v=1")).toThrow(/video/);
  });

  it("still rejects posts, videos and unrelated hosts", () => {
    expect(() => audienceProfile("x", "https://x.com/target/status/123")).toThrow();
    expect(() => audienceProfile("instagram", "https://instagram.com/p/abc")).toThrow();
    expect(() => audienceProfile("youtube", "https://youtube.com.evil.test/@user")).toThrow();
    expect(() => audienceProfile("x", "https://evil.twitter.com.test/target")).toThrow();
  });

  it("detects the platform from the pasted URL", () => {
    expect(detectAudiencePlatform("https://mobile.twitter.com/target")).toBe("x");
    expect(detectAudiencePlatform("www.youtube.com/@brand")).toBe("youtube");
    expect(detectAudiencePlatform("https://uk.linkedin.com/company/acme")).toBe("linkedin");
    expect(detectAudiencePlatform("https://youtu.be/abc")).toBeNull();
    expect(detectAudiencePlatform("not a url")).toBeNull();
  });

  it("reads a legacy /user/ channel with the YouTube forUsername lookup", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: "UC1234567890123456789012",
                snippet: { customUrl: "@brand" },
                statistics: { subscriberCount: "4200" },
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await readAudience("youtube", "https://youtube.com/user/LegacyName", {
      YOUTUBE_API_KEY: "k",
    });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("forUsername=LegacyName");
    expect(result.status).toBe("ok");
    expect(result.providerAccountId).toBe("UC1234567890123456789012");
  });

  it("gives LinkedIn showcase pages their own unsupported message", async () => {
    const result = await readAudience("linkedin", "https://www.linkedin.com/showcase/acme-labs/", {
      LINKEDIN_ACCESS_TOKEN: "t",
    });
    expect(result.errorCode).toBe("unsupported-profile");
    expect(result.evidence).toMatch(/showcase/i);
  });
});

describe("editing a profile URL (AU-7)", () => {
  const accounts = [
    { id: "a", platform: "youtube" as const, url: "https://youtube.com/@first" },
    { id: "b", platform: "youtube" as const, url: "https://youtube.com/@second" },
  ];

  it("validates with the add-profile rules and returns the normalized profile", () => {
    const result = validateProfileUrl("youtube", "youtube.com/@renamed", accounts, "a");
    expect(result).toMatchObject({
      ok: true,
      handle: "renamed",
      url: "https://youtube.com/@renamed",
    });
  });

  it("allows saving the profile's own URL but not another tracked profile's", () => {
    expect(validateProfileUrl("youtube", "https://youtube.com/@first", accounts, "a").ok).toBe(
      true,
    );
    const duplicate = validateProfileUrl("youtube", "https://youtube.com/@second", accounts, "a");
    expect(duplicate).toMatchObject({ ok: false, duplicateOf: "b" });
  });

  it("reports a host on another platform with one clear message", () => {
    const result = validateProfileUrl("youtube", "https://x.com/brand", accounts);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/YouTube/);
  });

  it("does not tell the owner to edit a URL without saying where", async () => {
    const result = await readAudience("github", "https://github.com/a/b", {});
    expect(result.errorCode).toBe("invalid-profile");
    expect(result.action).toMatch(/Edit profile/);
  });

  it("keys a legacy username separately from an @handle", () => {
    expect(audienceProfileKey("youtube", "https://youtube.com/user/brand")).not.toBe(
      audienceProfileKey("youtube", "https://youtube.com/@brand"),
    );
  });
});

describe("the same channel tracked twice is detected after its first reading (AU-8)", () => {
  it("groups profiles whose latest readings share a provider account id", () => {
    const reading = (providerAccountId: string) =>
      ({ provider: "YouTube Data API", providerAccountId }) as AudienceReading;
    const result = sameProviderAccounts(
      [
        { id: "handle", platform: "youtube" },
        { id: "channel", platform: "youtube" },
        { id: "other", platform: "youtube" },
      ],
      new Map([
        ["handle", reading("UC1")],
        ["channel", reading("UC1")],
        ["other", reading("UC2")],
      ]),
    );
    expect(result.get("handle")).toEqual(["channel"]);
    expect(result.get("channel")).toEqual(["handle"]);
    expect(result.has("other")).toBe(false);
  });
});
