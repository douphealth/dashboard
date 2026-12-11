// Regenerates docs/growth-control-room/CAPABILITY_MATRIX.md from the code the UI renders.
// Run: bun scripts/control-room-matrix.ts
import { writeFileSync } from "node:fs";
import { CAPABILITIES, CAPABILITY_AUDITED_AT } from "../src/lib/controlRoom/capabilities";
import { REGISTRY, REGISTRY_AUDITED_AT } from "../src/lib/controlRoom/registry.data";
import { REPO_GROUPS } from "../src/lib/controlRoom/types";

const esc = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
const lines: string[] = [
  "# Capability ownership matrix",
  "",
  `Generated from \`src/lib/controlRoom/capabilities.ts\` (audited ${CAPABILITY_AUDITED_AT}) by \`bun scripts/control-room-matrix.ts\`. Edit the code, not this file.`,
  "",
  "Evidence levels: **receipts in repo** = committed run output proves it ran; **code only** = implemented, no proof it runs; **docs claim** = README says so, not verified. Nothing here was verified against live analytics.",
  "",
  "| Capability | Owner | Duplicates (to retire or subordinate) | Data contract | Permission | Freshness | Evidence | Known failures |",
  "|---|---|---|---|---|---|---|---|",
];
for (const c of CAPABILITIES) {
  lines.push(
    `| ${esc(c.label)} | \`${c.owner}\` | ${c.duplicates.map((d) => `\`${d.repo}\`: ${esc(d.note)}`).join("<br>") || "none"} | ${esc(c.contract)} | ${c.permission} | ${esc(c.freshness)} | ${c.evidence} | ${c.failures.map(esc).join("<br>") || "none known"} |`,
  );
}
lines.push("", `## Repository inventory (${REGISTRY.length} repos, audited ${REGISTRY_AUDITED_AT})`, "");
for (const g of REPO_GROUPS) {
  const rows = REGISTRY.filter((r) => r.group === g);
  if (!rows.length) continue;
  lines.push(`### ${g} (${rows.length})`, "", "| Repo | Role | Lifecycle | Sites | Verified URL |", "|---|---|---|---|---|");
  for (const r of rows) {
    const life = r.archived ? "archived" : r.fork ? "fork" : r.variantOf ? `variant of \`${r.variantOf}\`` : r.outOfScope ? "outside portfolio" : "active";
    const url = r.links[0] ? `${r.links[0].url} (${r.links[0].auditStatus ?? "unreached"})` : "none";
    lines.push(`| \`${r.repo}\` | ${r.role} | ${life} | ${r.sites.join(", ") || "-"} | ${url} |`);
  }
  lines.push("");
}
writeFileSync(new URL("../docs/growth-control-room/CAPABILITY_MATRIX.md", import.meta.url), lines.join("\n") + "\n");
console.log("wrote", CAPABILITIES.length, "capabilities,", REGISTRY.length, "repos");
