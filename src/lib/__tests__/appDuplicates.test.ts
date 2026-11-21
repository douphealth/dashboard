import { describe, expect, it } from "vitest";
import { dedupeBuildProjects, groupBuildProjects } from "@/lib/buildProjectDedup";
import { groupRegistryRows, type RegistryRow } from "@/lib/assetRegistry";
import type { BuildProject } from "@/lib/db";

const app = (id: string, over: Partial<BuildProject> = {}): BuildProject => ({
  id, name: "Mice Solver Pro", platform: "lovable", projectUrl: "", deployedUrl: "", description: "", techStack: [],
  status: "deployed", startedDate: "", lastWorkedOn: "2026-01-01", nextSteps: "", githubRepo: "https://github.com/douphealth/mice-solver-pro", ...over,
});
const row = (id: string, appName: string, account: string, over: Partial<RegistryRow> = {}): RegistryRow => ({
  id, app: appName, productionUrl: "", repoUrl: account ? `https://github.com/${account}/${appName}` : "", cloudflareUrl: "", parentWebsite: "",
  priority: "medium", nextAction: "", account, deployedKind: "unknown", linkSource: "unmatched", liveRepo: null, appRecord: null, savedRepo: null, ...over,
});

describe("Apps & Funnels duplicates", () => {
  it("shows one app when the same repo was saved three times on different devices", () => {
    const list = [app("a"), app("b", { githubRepo: "https://github.com/DoupHealth/mice-solver-pro/" }), app("c", { name: "mice solver pro", githubRepo: "" })];
    expect(dedupeBuildProjects(list)).toHaveLength(1);
  });

  it("keeps the newest edit and fills its blanks from the other copies", () => {
    const [group] = groupBuildProjects([
      app("old", { lastWorkedOn: "2026-01-01", nextSteps: "Old plan", description: "Kept description" }),
      app("new", { lastWorkedOn: "2026-05-01", nextSteps: "New plan" }),
    ]);
    expect(group?.project.id).toBe("new");
    expect(group?.project.nextSteps).toBe("New plan");
    expect(group?.project.description).toBe("Kept description");
    expect(group?.duplicateIds).toEqual(["old"]);
  });

  it("keeps apps with different repositories separate", () => {
    expect(dedupeBuildProjects([app("a"), app("b", { name: "Index Engine", githubRepo: "https://github.com/douphealth/index-engine" })])).toHaveLength(2);
  });

  it("lists a project copied to three GitHub accounts plus Cloudflare as one row", () => {
    const groups = groupRegistryRows([
      row("1", "ai-image-engine", "papalexios"), row("2", "ai-image-engine", "papalexios01"),
      row("3", "ai-image-engine", "papalexios001-wq"), row("cf", "ai-image-engine", "", { cloudflareUrl: "https://dash.cloudflare.com/x" }),
      row("4", "ai-seo-rank", "papalexios"),
    ]);
    expect(groups).toHaveLength(2);
    const engine = groups.find((g) => g.app === "ai-image-engine");
    expect(engine?.copies).toHaveLength(4);
    expect(engine?.cloudflareUrl).toBe("https://dash.cloudflare.com/x");
  });
});
