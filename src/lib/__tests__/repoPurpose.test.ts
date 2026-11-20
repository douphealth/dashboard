import { describe, expect, it } from "vitest";
import { repoPurpose } from "@/lib/repoPurpose";
import type { RepoOpsRow } from "@/lib/repoOps";

const NOW = Date.parse("2026-11-20T00:00:00Z");
const row = (patch: Partial<RepoOpsRow> = {}): RepoOpsRow =>
  ({
    key: "o/r", owner: "o", name: "r", url: "https://github.com/o/r", visibility: "public",
    description: "", language: null, defaultBranch: "main", pushedAt: "2025-01-01T00:00:00Z",
    archived: false, fork: false, stars: 0, openIssues: 0, homepage: null, source: "live",
    plan: {} as never, saved: false, cloudflare: [], appUrl: null, appEvidence: null, ...patch,
  }) as RepoOpsRow;
const cfRow = (status: string) =>
  ({ kind: "pages", name: "site", domains: ["site.com"], status, health: status === "success" ? "live" : "failing",
     deployedAt: "2026-11-01T00:00:00Z" }) as never;

describe("repoPurpose", () => {
  it("marks repos building a live Cloudflare project as keep", () => {
    const p = repoPurpose(row({ cloudflare: [cfRow("success")] }), true, NOW);
    expect(p.role).toBe("serving");
    expect(p.detail).toContain("site.com");
    expect(p.cleanupCandidate).toBe(false);
  });
  it("explains a website link that is not on Cloudflare", () => {
    const p = repoPurpose(row({ appUrl: "https://app.example.org" }), true, NOW);
    expect(p.role).toBe("website");
    expect(p.detail).toContain("app.example.org");
  });
  it("never suggests deleting while Cloudflare data is incomplete", () => {
    expect(repoPurpose(row(), false, NOW)).toMatchObject({ role: "unknown", cleanupCandidate: false });
  });
  it("suggests cleanup after a year with no push, deployment, link, stars or issues", () => {
    expect(repoPurpose(row(), true, NOW)).toMatchObject({ role: "candidate", cleanupCandidate: true });
  });
  it("keeps repos pushed in the last 30 days", () => {
    expect(repoPurpose(row({ pushedAt: "2026-11-10T00:00:00Z" }), true, NOW).role).toBe("active");
  });
  it("does not suggest cleanup for repos with open issues", () => {
    expect(repoPurpose(row({ openIssues: 3 }), true, NOW)).toMatchObject({ role: "dormant", cleanupCandidate: false });
  });
});
