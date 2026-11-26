import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import SeoFocusBanner from "@/components/SeoFocusBanner";

// E2E-5: a website button on Home opens SEO scoped to that site; the first
// screen must say so and point to the scoped section further down.

describe("SEO website focus banner", () => {
  it("names the site and offers a jump to its section and a way back to all sites", () => {
    const html = renderToStaticMarkup(
      createElement(SeoFocusBanner, {
        siteName: "Plantastic Haven",
        onJump: () => undefined,
        onShowAll: () => undefined,
      }),
    );
    expect(html).toContain("Showing Plantastic Haven");
    expect(html).toContain("Go to Plantastic Haven");
    expect(html).toContain("Show all websites");
    expect(html).toContain('role="status"');
  });

  it("is rendered above the all-site Search performance dashboard on the SEO page", () => {
    const page = readFileSync(join(process.cwd(), "src/pages/SEOPage.tsx"), "utf8");
    const banner = page.indexOf("<SeoFocusBanner");
    const dashboard = page.indexOf("<SearchPerformanceDashboard");
    expect(banner).toBeGreaterThan(-1);
    expect(banner).toBeLessThan(dashboard);
  });
});
