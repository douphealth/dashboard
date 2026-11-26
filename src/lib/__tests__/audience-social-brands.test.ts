import { describe, expect, it } from "vitest";
import {
  audienceSeries,
  unifiedBrands,
  type PublerAccount,
  type SocialBrand,
} from "../socialPerformance";

const channel = (network: string, followers: { date: string; value: number }[]) => ({
  network,
  handle: null,
  reach: [],
  error: null,
  followers,
});

describe("combined follower chart (AU-4)", () => {
  it("starts when every included channel has data, so a late channel is not a spike", () => {
    const brands: SocialBrand[] = [
      {
        id: "1",
        label: "Brand",
        url: null,
        picture: null,
        channels: [
          channel("instagram", [
            { date: "2026-11-01", value: 5000 },
            { date: "2026-11-02", value: 5010 },
            { date: "2026-11-03", value: 5020 },
          ]),
          channel("pinterest", [{ date: "2026-11-03", value: 20000 }]),
          channel("threads", []),
        ],
      },
    ];
    expect(audienceSeries(brands)).toEqual([{ date: "2026-11-03", value: 25020 }]);
  });
});

describe("brand cards keep Publer insights (AU-5)", () => {
  const account = (workspace: string): PublerAccount => ({
    id: workspace,
    workspace,
    provider: "facebook",
    type: "page",
    name: "x",
    picture: null,
    locked: false,
    lastSync: null,
    scheduled: 0,
    nextPost: null,
  });
  const insight = (workspace: string, reach: number) => ({
    workspace,
    followers: { current: null, previous: null },
    reach: { current: reach, previous: null },
    engagement: { current: 1, previous: null },
    videoViews: { current: null, previous: null },
    linkClicks: { current: null, previous: null },
  });

  it("attaches the workspace insight even when its name differs from the Metricool label", () => {
    const rows = unifiedBrands({
      brands: [
        {
          id: "1",
          label: "GearUpToFit",
          url: "https://gearuptofit.com",
          picture: null,
          channels: [],
        },
      ],
      publerAccounts: [account("GearUpToFit.com")],
      publerInsights: [insight("GearUpToFit.com", 1234)],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].insights.map((i) => i.reach.current)).toEqual([1234]);
  });
});
