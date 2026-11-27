import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(__dirname, "..", "..", "..");
const cloudSync = readFileSync(join(root, "src/lib/cloudSync.ts"), "utf8");
const appStart = readFileSync(join(root, "src/start.ts"), "utf8");
const settings = readFileSync(join(root, "src/pages/SettingsPage.tsx"), "utf8");
const pkg = readFileSync(join(root, "package.json"), "utf8");

describe("standalone Google sync regression", () => {
  it("never initializes managed-platform auth or data services", () => {
    expect(cloudSync).not.toMatch(/supabase|lovable/i);
    expect(appStart).not.toMatch(/supabase|lovable/i);
  });

  it("uses private Google Drive app storage with durable pending changes", () => {
    expect(cloudSync).toContain("appDataFolder");
    expect(cloudSync).toContain("mc-cloud-dirty-records-v3");
    expect(cloudSync).toContain("Google Drive backup failed");
    expect(cloudSync).toContain("installMutationJournal");
    expect(cloudSync).toContain("MAX_PUSH_LATENCY_MS");
    expect(cloudSync).toContain("pagehide");
    expect(cloudSync).toContain("resolvePendingChange");
  });

  // Owner decision (November 2026, "option A"): keep Lovable's AI gateway for Smart
  // Find, the household checklist, AI import and voice transcription, and allow
  // nothing else from managed platforms at runtime. @supabase/supabase-js stays in
  // package.json only because Lovable's generated scaffold in src/integrations/supabase
  // imports it (generated files are Lovable's to change); no application code may.
  it("ships no managed-service runtime except the AI gateway the owner chose to keep", () => {
    const manifest = JSON.parse(pkg) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const lovable = (deps: Record<string, string>) =>
      Object.keys(deps).filter((name) => name.startsWith("@lovable.dev/")).sort();
    expect(lovable(manifest.dependencies)).toEqual(["@lovable.dev/ai-gateway"]);
    // Build tooling only; never bundled into the app.
    expect(lovable(manifest.devDependencies)).toEqual(["@lovable.dev/vite-tanstack-config"]);

    const sources = sourceFiles(join(root, "src"))
      .concat(sourceFiles(join(root, "workers")))
      .map((file) => ({ path: relative(root, file), text: readFileSync(file, "utf8") }))
      .filter(
        ({ path }) =>
          !path.startsWith("src/integrations/supabase/") &&
          !path.startsWith("src/generated/") &&
          !path.includes("__tests__"),
      );
    const importing = (pattern: RegExp) =>
      sources.filter(({ text }) => pattern.test(text)).map(({ path }) => path).sort();

    expect(importing(/from\s+["']@supabase\/|import\(\s*["']@supabase\/|integrations\/supabase/)).toEqual([]);
    // The gateway key stays server-side: only server functions and server modules load it.
    const gatewayUsers = importing(/["']@lovable\.dev\/ai-gateway["']/);
    expect(gatewayUsers.length).toBeGreaterThan(0);
    for (const path of gatewayUsers) expect(path).toMatch(/\.(functions|server)\.ts$|^src\/routes\/api\//);
    expect(settings).not.toMatch(/Supabase/);
  });

  it("never persists the unbounded cloud confirmation receipt map", () => {
    expect(cloudSync).toContain("LEGACY_RECEIPTS_KEY");
    expect(cloudSync).toContain("localStorage.removeItem(LEGACY_RECEIPTS_KEY)");
    expect(cloudSync).toContain("const receiptCache = new Map<string, string>()");
    expect(cloudSync).not.toMatch(/setItem\(RECEIPTS_KEY/);
    expect(cloudSync).not.toMatch(/setItem\(LEGACY_RECEIPTS_KEY/);
  });

});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) ? [path] : [];
  });
}
