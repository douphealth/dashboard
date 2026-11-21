import { describe, expect, it } from "vitest";
import { bingSources, gscSources, pickProperties } from "../searchPerformance.server";

describe("search data sources", () => {
  it("queries each website once, preferring a Domain property from any account", () => {
    const picked = pickProperties([
      { source: "service", urls: ["https://gearuptofit.com/", "sc-domain:plantastichaven.com"] },
      { source: "owner", urls: ["sc-domain:gearuptofit.com", "sc-domain:stainsolver.shop", "https://plantastichaven.com/"] },
    ]);
    expect(picked.size).toBe(3);
    expect(picked.get("gearuptofit.com")).toEqual({ url: "sc-domain:gearuptofit.com", source: "owner" });
    expect(picked.get("plantastichaven.com")).toEqual({ url: "sc-domain:plantastichaven.com", source: "service" });
    expect(picked.get("stainsolver.shop")?.source).toBe("owner");
  });

  it("adds the signed-in Google and Bing accounts only when their keys exist", () => {
    expect(gscSources({}, "sa-token")).toHaveLength(1);
    expect(gscSources({ LOVABLE_API_KEY: "l", GOOGLE_SEARCH_CONSOLE_API_KEY: "g" }, "sa-token")).toHaveLength(2);
    expect(bingSources({ BING_WEBMASTER_API_KEY: "k" })).toHaveLength(1);
    const both = bingSources({ BING_WEBMASTER_API_KEY: "k", LOVABLE_API_KEY: "l", BING_WEBMASTER_TOOLS_API_KEY: "b" });
    expect(both).toHaveLength(2);
    expect(both[1]?.url("GetUserSites", {})).toBe("https://connector-gateway.lovable.dev/bing_webmaster_tools/GetUserSites");
    expect(bingSources({ BING_WEBMASTER_API_KEY: "k", BING_WEBMASTER_API_KEY_2: "k2" })).toHaveLength(2);
    expect(bingSources({ BING_WEBMASTER_API_KEY: "k", BING_WEBMASTER_API_KEY_2: " k " })).toHaveLength(1);
  });
});
