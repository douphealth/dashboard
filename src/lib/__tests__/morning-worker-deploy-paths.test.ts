import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * AUD-6: the morning email Worker is redeployed only when a push touches one of the workflow's
 * `paths`. Every project file the Worker bundles must be covered, or a fix to a shared module
 * (audience maths, story scoring, ...) reaches the site but the email keeps the old rules.
 */
const root = resolve(import.meta.dirname, "../../..");
const workflow = readFileSync(
  resolve(root, ".github/workflows/morning-briefing-worker.yml"),
  "utf8",
);
const block = /\n {4}paths:\n((?: {6}- .+\n)+)/.exec(workflow)?.[1] ?? "";
const patterns = [...block.matchAll(/- "([^"]+)"/g)].map((m) => m[1]);

/** GitHub's path filter syntax as used here: `**` spans directories, `*` stays within one. */
const glob = (pattern: string) =>
  new RegExp(
    "^" +
      pattern
        .split("**")
        .map((part) =>
          part
            .split("*")
            .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]*"),
        )
        .join(".*") +
      "$",
  );
const covered = (file: string) => patterns.some((p) => glob(p).test(file));

/** Project files reachable from the Worker entry through value imports (type-only imports are not bundled). */
function workerGraph(entry: string): string[] {
  const options: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    allowImportingTsExtensions: true,
    jsx: ts.JsxEmit.ReactJSX,
    baseUrl: root,
    paths: { "@/*": ["./src/*"] },
  };
  const seen = new Set<string>();
  const queue = [resolve(root, entry)];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    const specifiers = [
      ...source.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;'"]*?\bfrom\s*["']([^"']+)["']/gm),
      ...source.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
      ...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
    ].map((m) => m[1]);
    for (const specifier of specifiers) {
      const resolved = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule;
      if (
        !resolved ||
        resolved.isExternalLibraryImport ||
        resolved.resolvedFileName.includes("node_modules")
      )
        continue;
      queue.push(resolved.resolvedFileName);
    }
  }
  return [...seen].map((file) => relative(root, file).split("\\").join("/")).sort();
}

describe("morning email Worker auto-deploy (AUD-6)", () => {
  const graph = workerGraph("workers/morning-briefing-cron/src/index.ts");

  it("finds the shared modules the Worker bundles", () => {
    expect(patterns.length).toBeGreaterThan(0);
    expect(graph).toContain("src/lib/morningBriefing/model.ts");
    expect(graph).toContain("src/lib/audienceMeasurements.ts");
  });

  it("redeploys when any bundled project file changes", () => {
    expect(graph.filter((file) => !covered(file))).toEqual([]);
  });

  it("redeploys when the dependencies or the compiler settings change", () => {
    for (const file of [
      "package.json",
      "package-lock.json",
      "bun.lock",
      "scripts/verify-worker-deploy.mjs",
      "tsconfig.json",
      ".github/workflows/morning-briefing-worker.yml",
    ])
      expect(covered(file), file).toBe(true);
  });
});

/**
 * BG-1 / OPS-9: the Worker must build from the repository root with the command the workflow and
 * the docs use, every pull request must prove that, and the Worker entry is typechecked.
 */
describe("morning email Worker build (BG-1, OPS-9)", () => {
  const wranglerToml = readFileSync(resolve(root, "workers/morning-briefing-cron/wrangler.toml"), "utf8");
  const ciTsconfig = ts.parseConfigFileTextToJson("tsconfig.json", readFileSync(resolve(root, "tsconfig.json"), "utf8"))
    .config as { include?: string[] };
  /** Top-level jobs of the workflow, by name. */
  const jobs = Object.fromEntries(
    (workflow.split(/\njobs:\n/)[1] ?? "")
      .split(/\n(?= {2}[\w-]+:\n)/)
      .map((chunk) => [/^ {2}([\w-]+):/.exec(chunk)?.[1] ?? "", chunk] as const),
  );

  it("has no cwd-relative tsconfig key, which breaks the build when run from the repository root", () => {
    expect(wranglerToml).not.toMatch(/^\s*tsconfig\s*=/m);
  });

  it("pins one exact wrangler version everywhere it runs", () => {
    const versions = [...workflow.matchAll(/wrangler@([^\s"']+)/g)].map((m) => m[1]);
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(new Set(versions).size).toBe(1);
  });

  it("bundles the Worker on every pull request with a secret-free dry run", () => {
    expect(workflow).toMatch(/^\s{2}pull_request:/m);
    const build = jobs.build ?? "";
    expect(build).toMatch(/wrangler@[\d.]+ deploy --dry-run --outdir \S+ --config workers\/morning-briefing-cron\/wrangler\.toml/);
    expect(build).not.toMatch(/secrets\./);
    // Deploying needs a green build first, and never runs for a pull request.
    expect(jobs.deploy ?? "").toMatch(/\n {4}needs: build\n/);
    expect(jobs.deploy ?? "").toMatch(/\n {4}if: github\.event_name != 'pull_request'\n/);
  });

  it("rejects stale manual reruns before deploying", () => {
    const deploy = jobs.deploy ?? "";
    expect(deploy).toContain("git ls-remote --exit-code origin refs/heads/main");
    expect(deploy).toContain('if [ "$GITHUB_REF" != "refs/heads/main" ] || [ "$current" != "$GITHUB_SHA" ]');
    expect(deploy.indexOf("git ls-remote")).toBeLessThan(deploy.indexOf("- name: Deploy"));
  });

  it("runs the pull request build for the same paths that trigger a deploy", () => {
    const lists = [...workflow.matchAll(/\n {4}paths:\n((?: {6}- .+\n)+)/g)].map((m) => m[1]);
    expect(lists).toHaveLength(2);
    expect(lists[1]).toBe(lists[0]);
  });

  it("typechecks the Worker entry with the project", () => {
    const included = (ciTsconfig.include ?? []).some((pattern) => glob(pattern).test("workers/morning-briefing-cron/src/index.ts"));
    expect(included).toBe(true);
  });
});

/** OPS-1: a skipped or stale deploy must be visible, and the Worker must know which commit it runs. */
describe("morning email Worker deploy reporting (OPS-1)", () => {
  const deploy = workflow.slice(workflow.indexOf("\n  deploy:\n"));

  it("fails the run when deploy credentials are missing, never a green skipped deploy", () => {
    const gate = deploy.slice(deploy.indexOf("Require deploy credentials"));
    expect(gate).toMatch(/::error[^\n]*not deployed/i);
    expect(gate.slice(0, gate.indexOf("- uses: actions/setup-node"))).toMatch(/\n\s*exit 1\n/);
    expect(deploy).toContain("$GITHUB_STEP_SUMMARY");
    expect(deploy).not.toContain("::notice::");
    expect(deploy).not.toMatch(/::warning[^\n]*not deployed/i);
  });

  it("verifies the live cron schedule and version after deploying", () => {
    expect(deploy.indexOf("verify-worker-deploy.mjs")).toBeGreaterThan(deploy.indexOf("--var \"BUILD_SHA"));
    expect(deploy).toMatch(/EXPECTED_SHA: \$\{\{ github\.sha \}\}/);
  });

  it("deploys with the commit it was built from", () => {
    expect(deploy).toMatch(/wrangler@[\d.]+ deploy --config workers\/morning-briefing-cron\/wrangler\.toml --var "BUILD_SHA:\$\{GITHUB_SHA\}"/);
  });

  it("syncs the scheduler secret after deploying, only when the repository has it, never inline", () => {
    const sync = deploy.slice(deploy.indexOf("secret put DIGEST_CRON_SECRET") - 400);
    expect(deploy.indexOf("secret put DIGEST_CRON_SECRET")).toBeGreaterThan(deploy.indexOf("--var \"BUILD_SHA"));
    expect(sync).toMatch(/if: [^\n]*env\.DIGEST_CRON_SECRET != ''/);
    expect(deploy).toMatch(/DIGEST_CRON_SECRET: \$\{\{ secrets\.DIGEST_CRON_SECRET \}\}/);
    expect(sync).toMatch(/printf '%s' "\$DIGEST_CRON_SECRET" \| npx --yes wrangler@[\d.]+ secret put DIGEST_CRON_SECRET/);
  });
});
