import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const workflow = read(".github/workflows/application-quality.yml");
const SUITES = ["application-quality", "version-quality", "browser-reliability", "library-quality"];

/** The steps of the single quality job, split on their "- name:" / "- uses:" / "- run:" entries. */
function steps(yaml: string) {
  return yaml.split(/\n {6}- /).slice(1).map((step) => step.trim());
}

describe("browser quality gate", () => {
  it("runs only the browser checks; the other workflows keep typecheck, lint, tests and the build", () => {
    for (const command of ["bun run typecheck", "bun run lint", "bun run test", "bun run build:cloudflare"]) {
      expect(workflow, command).not.toContain(command);
    }
    const ci = read(".github/workflows/ci.yml");
    for (const command of ["bun run typecheck", "bun run lint", "bun run test", "bun run build"]) expect(ci).toContain(command);
    expect(read(".github/workflows/cloudflare-build-check.yml")).toContain("bun run build:cloudflare");
  });

  it("runs each suite in its own step, even after another suite fails", () => {
    const all = steps(workflow);
    for (const suite of SUITES) {
      const owning = all.filter((step) => step.includes(`node scripts/${suite}.mjs`));
      expect(owning, suite).toHaveLength(1);
      expect(owning[0], suite).toMatch(/if: \$\{\{ !cancelled\(\) && steps\.server\.outcome == 'success' \}\}/);
      for (const other of SUITES.filter((s) => s !== suite)) expect(owning[0]).not.toContain(`scripts/${other}.mjs`);
    }
    expect(workflow).toContain("GITHUB_STEP_SUMMARY");
  });

  it("syntax-checks every browser runner and helper module the suites load", () => {
    const syntax = steps(workflow).find((step) => step.startsWith("name: Check browser runner syntax"))!;
    const loaded = new Set<string>();
    for (const suite of SUITES) {
      for (const match of read(`scripts/${suite}.mjs`).matchAll(/["']\.\/([\w-]+)\.mjs["']/g)) loaded.add(match[1]);
    }
    for (const name of [...SUITES, ...loaded]) expect(syntax, name).toMatch(new RegExp(`\\b${name}\\b`));
  });

  it("checks today's vault format and app labels, not ones the app has replaced", () => {
    const scripts = readdirSync(join(process.cwd(), "scripts")).filter((f) => f.endsWith(".mjs")).map((f) => read(`scripts/${f}`)).join("\n");
    // New secrets are written as mcenc:v3 (older v2 values stay readable, but nothing new is v2).
    expect(scripts).not.toMatch(/startsWith\(['"]mcenc:v2:['"]\)/);
    // Renamed in the app: the mobile menu button and its dialog.
    expect(scripts).not.toContain("Open all workspaces");
    expect(scripts).not.toContain("Everything, in one place.");
    // The Credentials page is behind the private vault gate.
    expect(read("scripts/intake-quality.mjs")).toContain("ensureVaultUnlocked");
    expect(read("scripts/premium-quality.mjs")).toContain("ensureVaultUnlocked");
  });
});
