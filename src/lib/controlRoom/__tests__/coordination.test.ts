import { describe, expect, it } from "vitest";
import {
  findEditConflicts,
  judgeDomain,
  normalizeUrl,
  parseCoordFile,
  type PublisherResult,
} from "../coordination";

const AEO = "douphealth/aeo-optimization";
const AMZ = "douphealth/amazon-optimization";
const IE = "douphealth/index-engine";
const HERMES = "douphealth/alexios-hermes-control-plane";

const file = (repo: string, claims: unknown[], extra: Record<string, unknown> = {}) => ({
  schema: "portfolio-coord/1",
  repo,
  domain: "gearuptofit.com",
  updated: "2026-12-10",
  acts: ["edit", "indexnow"],
  covers: ["edit", "indexnow"],
  claims,
  ...extra,
});

describe("parseCoordFile", () => {
  it("rejects a file that names another repository or domain", () => {
    expect(parseCoordFile(file(AMZ, []), AEO, "gearuptofit.com")).toBeNull();
    expect(parseCoordFile(file(AEO, []), AEO, "plantastichaven.com")).toBeNull();
    expect(
      parseCoordFile({ ...file(AEO, []), schema: "portfolio-coord/2" }, AEO, "gearuptofit.com"),
    ).toBeNull();
  });

  it("keeps only well-formed claims", () => {
    const f = parseCoordFile(
      file(AEO, [
        { kind: "edit", url: "https://gearuptofit.com/a/", day: "2026-12-09", post_id: 42 },
        { kind: "delete", url: "https://gearuptofit.com/b/", day: "2026-12-09" },
        { kind: "edit", url: "https://gearuptofit.com/c/", day: "yesterday" },
      ]),
      AEO,
      "gearuptofit.com",
    )!;
    expect(f.claims).toHaveLength(1);
    expect(f.claims[0]).toMatchObject({ kind: "edit", postId: "42", exact: true });
  });
});

describe("findEditConflicts", () => {
  const parse = (repo: string, claims: unknown[]) =>
    parseCoordFile(file(repo, claims), repo, "gearuptofit.com")!;

  it("flags one URL edited by two engines within the window, ignoring www and trailing slash", () => {
    const out = findEditConflicts(
      [
        parse(AEO, [
          { kind: "edit", url: "https://www.gearuptofit.com/best-shoes/", day: "2026-12-08" },
        ]),
        parse(AMZ, [
          { kind: "edit", url: "https://gearuptofit.com/best-shoes", day: "2026-12-10" },
        ]),
      ],
      "gearuptofit.com",
      3,
    );
    expect(out).toEqual([
      {
        domain: "gearuptofit.com",
        url: "gearuptofit.com/best-shoes",
        repos: [AEO, AMZ],
        days: ["2026-12-08", "2026-12-10"],
      },
    ]);
  });

  it("does not flag edits further apart than the window, by the same engine, or inexact", () => {
    expect(
      findEditConflicts(
        [
          parse(AEO, [
            { kind: "edit", url: "https://gearuptofit.com/a/", day: "2026-12-01" },
            { kind: "edit", url: "https://gearuptofit.com/b/", day: "2026-12-09" },
            { kind: "edit", url: "https://gearuptofit.com/b/", day: "2026-12-10" },
            { kind: "edit", url: "https://gearuptofit.com/c/", day: "2026-12-10" },
          ]),
          parse(AMZ, [
            { kind: "edit", url: "https://gearuptofit.com/a/", day: "2026-12-09" },
            { kind: "edit", url: "https://gearuptofit.com/c/", day: "2026-12-10", exact: false },
            { kind: "indexnow", url: "https://gearuptofit.com/b/", day: "2026-12-10" },
          ]),
        ],
        "gearuptofit.com",
        3,
      ),
    ).toEqual([]);
  });

  it("normalizes URLs to host + path", () => {
    expect(normalizeUrl("https://WWW.Example.com/Path/?q=1")).toBe("example.com/Path");
    expect(normalizeUrl("https://example.com")).toBe("example.com/");
  });
});

describe("judgeDomain", () => {
  const pub = (
    repo: string,
    claims: unknown[] = [],
    extra: Record<string, unknown> = {},
  ): PublisherResult => ({
    repo,
    state: "published",
    file: parseCoordFile(file(repo, claims, extra), repo, "gearuptofit.com"),
  });

  it("is uncoordinated while a known editor publishes no claims", () => {
    const d = judgeDomain(
      "gearuptofit.com",
      [pub(AEO), pub(AMZ), { repo: IE, state: "none", file: null }, pub(HERMES)],
      null,
    );
    expect(d.verdict).toBe("uncoordinated");
    expect(d.reasons.join(" ")).toMatch(/index-engine publishes no claims/);
  });

  it("is uncoordinated when an editor's claims do not cover its edits", () => {
    const d = judgeDomain(
      "gearuptofit.com",
      [pub(AEO), pub(AMZ, [], { covers: ["indexnow"] }), pub(IE), pub(HERMES)],
      null,
    );
    expect(d.verdict).toBe("uncoordinated");
    expect(d.reasons).toContain(
      "amazon-optimization edits gearuptofit.com but its claims do not cover edits",
    );
  });

  it("is coordinated only when every editor publishes, covers edits and nothing overlaps", () => {
    const d = judgeDomain("gearuptofit.com", [pub(AEO), pub(AMZ), pub(IE), pub(HERMES)], {
      day: "2026-12-10",
      overlaps: { window_days: 30, submitted_by_both: 4, posts_edited_by_both: 0 },
    });
    expect(d.verdict).toBe("coordinated");
    expect(d.overlapReport).toMatchObject({
      windowDays: 30,
      submittedByBoth: 4,
      postsEditedByBoth: 0,
      inspectedByBoth7d: null,
    });
  });

  it("puts edit conflicts first among the reasons", () => {
    const d = judgeDomain(
      "gearuptofit.com",
      [
        pub(AEO, [{ kind: "edit", url: "https://gearuptofit.com/x/", day: "2026-12-10" }]),
        pub(AMZ, [{ kind: "edit", url: "https://gearuptofit.com/x/", day: "2026-12-10" }]),
        pub(IE),
        pub(HERMES),
      ],
      null,
    );
    expect(d.conflicts).toHaveLength(1);
    expect(d.reasons[0]).toMatch(/^1 URL\(s\) edited by two engines/);
  });
});
