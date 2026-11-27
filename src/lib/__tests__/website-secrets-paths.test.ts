import { describe, expect, it } from "vitest";
import { parseCredentialsDump } from "../parseCredentialsDump";
import { moveWebsitePasswordsToVault } from "../aiImport.functions";
import { briefingSnapshotRecords, sourceFromBackupRecords } from "../morningBriefing/model";

const dump = [
  "siteone.com\tsitetwo.com",
  "WordPress Access\tWordPress Access",
  "https://siteone.com/wp-admin\thttps://sitetwo.com/wp-admin",
  "adminA\tadminB",
  "WP-PASS-A\tWP-PASS-B",
  "editorA\teditorB",
  "WP-PASS-A2\tWP-PASS-B2",
  "CyberPanel\tCyberPanel",
  "1.2.3.4:8090\t5.6.7.8:8090",
  "admin\tadmin",
  "CP-PASS-A\tCP-PASS-B",
].join("\n");

describe("hosting dump import", () => {
  it("keeps the secondary WordPress password out of website notes; it lives in its vault entry", () => {
    const groups = parseCredentialsDump(dump)!;
    const websites = groups.find((g) => g.target === "websites")!.items;
    const credentials = groups.find((g) => g.target === "credentials")!.items;
    const one = websites.find((w) => w.url === "https://siteone.com")!;
    expect(one.notes).toContain("Secondary WP user: editorA");
    expect(one.notes).not.toContain("WP-PASS-A2");
    expect(JSON.stringify(websites.map((w) => w.notes))).not.toMatch(/WP-PASS-[AB]2/);
    const secondary = credentials.find((c) => c.label === "WordPress (secondary) — Siteone");
    expect(secondary).toMatchObject({ username: "editorA", password: "WP-PASS-A2" });
  });
});

describe("AI import", () => {
  it("moves WordPress and hosting passwords from website items into credential items", () => {
    const categories = moveWebsitePasswordsToVault([
      { target: "websites", items: [{ name: "Site One", url: "https://siteone.com", wpAdminUrl: "https://siteone.com/wp-admin", wpUsername: "adminA", wpPassword: "AI-WP-PASS", hostingProvider: "CyberPanel", hostingLoginUrl: "https://1.2.3.4:8090", hostingUsername: "admin", hostingPassword: "AI-HOST-PASS" }] },
      { target: "tasks", items: [{ title: "Keep me" }] },
    ]);
    const websites = categories.find((c) => c.target === "websites")!.items;
    expect(JSON.stringify(websites)).not.toMatch(/AI-WP-PASS|AI-HOST-PASS/);
    expect(websites[0]).toMatchObject({ wpUsername: "adminA", hostingUsername: "admin" });
    const vault = categories.find((c) => c.target === "credentials")!.items;
    expect(vault).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "WordPress — Site One", username: "adminA", password: "AI-WP-PASS", url: "https://siteone.com/wp-admin" }),
      expect.objectContaining({ label: "CyberPanel — Site One", username: "admin", password: "AI-HOST-PASS" }),
    ]));
    expect(categories.find((c) => c.target === "tasks")!.items).toEqual([{ title: "Keep me" }]);
  });

  it("appends to an existing credentials group without changing the input", () => {
    const input = [
      { target: "credentials" as const, items: [{ label: "Existing", password: "x" }] },
      { target: "websites" as const, items: [{ url: "siteone.com", wpPassword: "AI-WP-PASS" }] },
    ];
    const snapshot = JSON.stringify(input);
    const out = moveWebsitePasswordsToVault(input);
    expect(out.find((c) => c.target === "credentials")!.items.map((i) => i.label)).toEqual(["Existing", "WordPress — siteone.com"]);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

describe("morning email snapshot", () => {
  it("keeps only briefing tables and drops secret fields before the server stores it", () => {
    const records = {
      "websites::w1": { data: { id: "w1", name: "Site", url: "https://site.com", status: "down", wpPassword: "SNAP-WP", hostingPassword: "SNAP-HOST", wpUsername: "admin" }, deleted: false, updatedAt: "", revision: "1" },
      "credentials::c1": { data: { id: "c1", label: "Bank", password: "mcenc:v3:AAAA" }, deleted: false, updatedAt: "", revision: "1" },
      "notes::n1": { data: { id: "n1", title: "Private note" }, deleted: false, updatedAt: "", revision: "1" },
      "tasks::t1": { data: { id: "t1", title: "Do it" }, deleted: false, updatedAt: "", revision: "1" },
      "tasks::t2": { data: null, deleted: true, updatedAt: "", revision: "1" },
    };
    const kept = briefingSnapshotRecords(records);
    expect(Object.keys(kept).sort()).toEqual(["tasks::t1", "websites::w1"]);
    expect(JSON.stringify(kept)).not.toMatch(/SNAP-WP|SNAP-HOST|mcenc|Private note/);
    expect(kept["websites::w1"].data).toMatchObject({ name: "Site", status: "down", wpUsername: "admin" });
    // The email still sees the same rows.
    expect(sourceFromBackupRecords(kept).websites).toHaveLength(1);
    expect(sourceFromBackupRecords(kept).tasks).toHaveLength(1);
  });
});
