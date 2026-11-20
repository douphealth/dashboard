import { describe, expect, it } from "vitest";
import { applyLatest, compareVersions, pluginSlug } from "@/lib/wpPluginUpdates";
import { parseFeedGenerator, parseHomepage, parseRobots, phpFromHeader, safePublicUrl } from "@/lib/wpProbe";
import { filterFleet, fleetRow } from "@/lib/wpFleet";
import type { WpPlugin } from "@/lib/wpClient";

const plugin = (plugin: string, version: string): WpPlugin => ({ plugin, version, name: plugin, status: "active" });

describe("plugin update detection", () => {
  it("compares dotted versions numerically", () => {
    expect(compareVersions("5.10", "5.9")).toBe(1);
    expect(compareVersions("6.8", "6.8.0")).toBe(0);
    expect(compareVersions("28.9", "29.0")).toBe(-1);
  });
  it("uses the folder name as the WordPress.org slug", () => {
    expect(pluginSlug("wordpress-seo/wp-seo.php")).toBe("wordpress-seo");
  });
  it("marks newer directory versions as updates and unlisted plugins as unknown, never up to date", () => {
    const out = applyLatest([plugin("akismet/akismet.php", "5.3"), plugin("seo/seo.php", "28.9"), plugin("premium/p.php", "1.0")], {
      akismet: "5.7.2", seo: "28.9", premium: null,
    });
    expect(out.map((p) => p.update_state)).toEqual(["available", "none", "unknown"]);
    expect(out.filter((p) => p.update === "available")).toHaveLength(1);
  });
});

describe("public probe parsing", () => {
  it("reads the WordPress version from the generator meta or the feed", () => {
    expect(parseHomepage('<meta name="generator" content="WordPress 6.8.1" />').wpVersion).toBe("6.8.1");
    expect(parseFeedGenerator("<generator>https://wordpress.org/?v=6.7.2</generator>")).toBe("6.7.2");
  });
  it("detects noindex and robots.txt blocking every crawler", () => {
    expect(parseHomepage('<meta content="noindex, follow" name="robots">').noindex).toBe(true);
    expect(parseRobots("User-agent: *\nDisallow: /\nSitemap: https://x.com/s.xml").blocksAll).toBe(true);
    expect(parseRobots("User-agent: *\nDisallow: /wp-admin/").blocksAll).toBe(false);
  });
  it("reads the PHP version from X-Powered-By", () => {
    expect(phpFromHeader("PHP/7.4.33")).toBe("7.4.33");
  });
  it("refuses private or non-public addresses", () => {
    expect(safePublicUrl("http://127.0.0.1")).toBeNull();
    expect(safePublicUrl("localhost")).toBeNull();
    expect(safePublicUrl("https://example.com:8443")).toBeNull();
    expect(safePublicUrl("example.com")?.hostname).toBe("example.com");
  });
});

describe("fleet rows", () => {
  const probe = {
    url: "x", ok: true, status: 200, finalUrl: "x", responseMs: 400, httpsRedirect: true, wpVersion: "6.5.2",
    versionSource: "meta-generator" as const, restApi: true, server: null, phpVersion: "8.2.1", hsts: true, cache: null,
    title: "t", description: "d", canonical: null, ogTitle: null, ogImage: null, noindex: false,
    robots: { found: true, blocksAll: false, sitemapLinks: 1 }, sitemapUrl: "x", error: null, checkedAt: new Date().toISOString(),
  };
  it("flags WordPress behind the latest release", () => {
    const row = fleetRow({ id: "a", name: "A", url: "https://a.com", hasCredentials: false, reachable: true, probe }, "6.8.1");
    expect(row.state).toBe("attention");
    expect(filterFleet([row], "core")).toHaveLength(1);
  });
  it("unknown plugin updates stay unknown without an app password", () => {
    const row = fleetRow({ id: "a", name: "A", url: "https://a.com", hasCredentials: false, reachable: true, probe }, "6.5.2");
    expect(row.pluginUpdates).toBeNull();
    expect(row.state).toBe("ok");
  });
});
