// @vitest-environment jsdom
// PERF-5: the shared table hooks are in the app shell, so everything they import
// statically is downloaded before any page renders. App de-duplication pulls the whole
// public GitHub catalog (about 75 KB), and only pages use it, so it loads with the
// first build-project read instead, and the hooks stay live.
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { BuildProject } from "@/lib/db";
import { db } from "@/lib/db";
import { useBuildProjectGroups, useBuildProjects } from "@/hooks/useTableData";

const root = resolve(import.meta.dirname, "../../..");
afterEach(() => cleanup());

const app = (id: string, name: string, patch: Partial<BuildProject> = {}): BuildProject =>
  ({
    id,
    name,
    description: "",
    platform: "lovable",
    status: "building",
    techStack: [],
    lastWorkedOn: "2026-11-01",
    createdAt: "2026-10-01",
    ...patch,
  }) as unknown as BuildProject;

describe("build-project hooks stay out of the app shell (PERF-5)", () => {
  it("the shared table hooks do not import app de-duplication statically", () => {
    const hooks = readFileSync(resolve(root, "src/hooks/useTableData.ts"), "utf8");
    expect(hooks).not.toMatch(/^import \{[^}]*\} from "@\/lib\/buildProjectDedup";/m);
    expect(hooks).toMatch(/import\("@\/lib\/buildProjectDedup"\)/);
  });

  it("still collapses copies and follows later edits", async () => {
    await db.buildProjects.bulkPut([
      app("a1", "Gear Up To Fit", { githubRepo: "https://github.com/owner/gear-up" }),
      app("a2", "Gear Up To Fit", {
        githubRepo: "https://github.com/Owner/gear-up.git",
        lastWorkedOn: "2026-11-02",
      }),
      app("b1", "Recipe Box"),
    ]);
    let names: string[] = [];
    let groups: Array<{ id: string; duplicates: number }> = [];
    function Consumer() {
      names = useBuildProjects().map((project) => project.name);
      groups = useBuildProjectGroups().map((group) => ({
        id: group.project.id,
        duplicates: group.duplicateIds.length,
      }));
      return null;
    }
    render(createElement(Consumer));
    await waitFor(() => expect(names.sort()).toEqual(["Gear Up To Fit", "Recipe Box"]));
    await waitFor(() =>
      expect(groups.find((group) => group.id === "a2")).toEqual({ id: "a2", duplicates: 1 }),
    );
    await act(async () => {
      await db.buildProjects.put(app("c1", "Trail Planner"));
    });
    await waitFor(() =>
      expect(names.sort()).toEqual(["Gear Up To Fit", "Recipe Box", "Trail Planner"]),
    );
  });
});
