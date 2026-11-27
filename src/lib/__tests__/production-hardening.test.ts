import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("production hardening gates", () => {
  it("the retired Supabase/Resend digest route and its hourly GitHub workflow are gone", () => {
    // The morning email is sent by the Cloudflare Worker alone (AGENTS.md); the old route was
    // unauthenticated on GET, needed Supabase, and its workflow woke up every hour for nothing.
    for (const file of [
      "src/routes/api/public/digest.ts",
      "src/lib/dailyDigestSync.ts",
      "src/lib/dailyDigestSnapshot.ts",
      "src/lib/email-templates/overdue-digest.tsx",
      ".github/workflows/daily-mission-control-email.yml",
    ]) expect(existsSync(join(root, file)), file).toBe(false);
    for (const workflow of readdirSync(join(root, ".github/workflows")))
      expect(read(`.github/workflows/${workflow}`), workflow).not.toMatch(/api\/public\/digest|MISSION_CONTROL_DIGEST_CRON_SECRET/);
    expect(read("src/routeTree.gen.ts")).not.toContain("/api/public/digest");
    expect(read("src/lib/email-templates/registry.ts")).not.toContain("overdue-digest");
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
