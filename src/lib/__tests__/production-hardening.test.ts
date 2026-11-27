import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

describe("production hardening gates", () => {
  it("ships no second email system: no digest route, scheduler or outside mail service", () => {
    // The morning email is sent only by the Cloudflare Worker (AGENTS.md). The
    // retired digest stored snapshots in Supabase and mailed through Mailflare
    // or Resend; none of it may come back.
    for (const path of [
      "src/routes/api/public/digest.ts",
      "src/lib/dailyDigestSync.ts",
      "src/lib/dailyDigestSnapshot.ts",
      "src/lib/email-templates/overdue-digest.tsx",
      ".github/workflows/daily-mission-control-email.yml",
    ])
      expect(existsSync(join(root, path)), path).toBe(false);
    expect(read("src/lib/email-templates/registry.ts")).not.toContain("overdue-digest");
    const routes = read("src/routeTree.gen.ts");
    expect(routes).not.toContain("/api/public/digest");
    for (const dir of ["src/routes", "src/lib"]) {
      for (const file of sourceFiles(join(root, dir))) {
        const text = readFileSync(file, "utf8");
        expect(text, file).not.toMatch(/MAILFLARE_|RESEND_API_KEY|api\.resend\.com/);
      }
    }
    for (const workflow of readdirSync(join(root, ".github/workflows")))
      expect(read(`.github/workflows/${workflow}`), workflow).not.toMatch(/api\/public\/digest|MISSION_CONTROL_DIGEST_CRON_SECRET/);
    expect(read("src/lib/email-templates/registry.ts")).toContain('"morning-briefing"');
  });

  it("account sync is restricted to Google's private app storage", () => {
    const src = read("src/lib/cloudSync.ts");
    expect(src).toContain('GDRIVE_APPDATA_SCOPE');
    expect(src).toContain('parents: ["appDataFolder"]');
    expect(src).not.toMatch(/supabase|lovable/i);
  });

  it("CI blocks tracked env files and makes lint blocking", () => {
    const src = read(".github/workflows/ci.yml");
    expect(src).toContain("Block tracked environment files");
    expect(src).not.toContain("continue-on-error");
  });
});
