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
      "tsconfig.json",
      ".github/workflows/morning-briefing-worker.yml",
    ])
      expect(covered(file), file).toBe(true);
  });
});
