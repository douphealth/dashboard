// PERF-5: the first section's code must start downloading while local storage
// opens (not after the loading splash), pages must stay out of the startup
// bundle, and icons must not arrive as dozens of tiny files.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const layout = readFileSync(resolve(root, "src/layouts/DashboardLayout.tsx"), "utf8");
const config = readFileSync(resolve(root, "vite.config.ts"), "utf8");

describe("startup critical path (PERF-5)", () => {
  it("loads every page lazily, including Google Tasks", () => {
    expect(layout).not.toMatch(/^import \w+ from "@\/pages\//m);
    expect(layout).toMatch(/"google-tasks": \(\) => import\("@\/pages\/GoogleTasksPage"\)/);
  });

  it("starts the first section's download at module load, honouring #section and ?section links", () => {
    const moduleScope = layout.slice(0, layout.indexOf("export default function DashboardLayout"));
    expect(moduleScope).toMatch(/sectionFromHash\(window\.location\.hash\)/);
    expect(moduleScope).toMatch(/searchParams\.get\("section"\)/);
    expect(moduleScope).toMatch(/void importer\(\)\.catch/);
  });

  it("groups icons into one chunk and enforces a startup bundle budget", () => {
    expect(config).toMatch(/codeSplitting:\s*\{\s*groups:\s*\[\s*\{\s*name:\s*"icons"/);
    expect(config).toMatch(/startupBudgetPlugin\(\)/);
    expect(config).toMatch(/STARTUP_JS_BUDGET_FILES = \d+/);
  });
});
