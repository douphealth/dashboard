import { describe, expect, it } from "vitest";
import { buildMorningBriefing, type BriefingSource } from "../model";

// LOOP-2 / LOOP-5: the email lists each finding once, even when two devices
// saved it under different ids, and never repeats an overdue task (already in
// the Overdue list) as a "Decide:" line.

const source = (decisions: Record<string, unknown>[]): BriefingSource => ({
  tasks: [],
  payments: [],
  reminders: [],
  habits: [],
  decisions,
  validations: [],
  websites: [],
  seoIssues: [],
  streamItems: [],
});
const finding = (patch: Record<string, unknown>) => ({
  id: "a",
  title: "Homepage noindex",
  severity: "critical",
  status: "open",
  source: "seo",
  groupKey: "seo|site|indexing|homepage noindex",
  updatedAt: "2026-11-20T10:00:00Z",
  ...patch,
});

describe("morning email decision lines", () => {
  it("lists one line per finding identity, keeping the newest copy", () => {
    const b = buildMorningBriefing(
      source([
        finding({ id: "device-a", recommendation: "old wording" }),
        finding({ id: "device-b", recommendation: "new wording", updatedAt: "2026-11-21T10:00:00Z" }),
      ]),
      { now: new Date("2026-11-26T07:00:00Z"), timeZone: "UTC" },
    );
    expect(b.decisions).toHaveLength(1);
    expect(b.decisions[0].recommendation).toBe("new wording");
  });

  it("skips overdue-task findings and merged copies", () => {
    const b = buildMorningBriefing(
      source([
        finding({ id: "t", source: "task", title: "Review overdue task: Renew hosting plan", groupKey: "task-rot|t1" }),
        finding({ id: "m", mergedInto: "x", groupKey: "seo|other" }),
        finding({ id: "s" }),
      ]),
      { now: new Date("2026-11-26T07:00:00Z"), timeZone: "UTC" },
    );
    expect(b.decisions.map((d) => d.title)).toEqual(["Homepage noindex"]);
  });
});
