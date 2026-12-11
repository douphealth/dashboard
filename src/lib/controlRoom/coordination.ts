/**
 * Pure portfolio-coord/1 parsing and cross-engine conflict detection.
 * Contract: douphealth/index-engine contracts/portfolio-coord.v1.schema.json (authored by aeo-optimization).
 * Fail closed: an engine known to edit a domain that publishes no complete edit claims makes the
 * domain "uncoordinated"; a missing file is never read as "nothing happened".
 */
import type {
  CoordClaim,
  CoordFile,
  CoordKind,
  DomainCoordination,
  EditConflict,
  PublisherState,
} from "./types";
import { arr, num, obj, str } from "./indexEngine";

const KINDS: readonly CoordKind[] = ["bing", "indexnow", "inspect", "edit"];
const isKind = (x: unknown): x is CoordKind =>
  typeof x === "string" && (KINDS as readonly string[]).includes(x);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Engines that publish (or must publish) portfolio-coord/1 claims at data/coord/<domain>.json on main. */
export const COORD_PUBLISHERS = [
  "douphealth/index-engine",
  "douphealth/aeo-optimization",
  "douphealth/amazon-optimization",
  "douphealth/backlink-command-center",
  "douphealth/growthpilot-ai",
  "douphealth/alexios-hermes-control-plane",
] as const;

/**
 * Engines the audit saw editing posts on portfolio sites (code + committed receipts). Their silence
 * is a coordination gap, not an absence of edits.
 */
export const KNOWN_EDITORS: readonly string[] = [
  "douphealth/aeo-optimization",
  "douphealth/amazon-optimization",
  "douphealth/index-engine",
  "douphealth/alexios-hermes-control-plane",
];

export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return host + path;
  } catch {
    return url.trim().toLowerCase();
  }
}

export function parseCoordFile(
  raw: unknown,
  expectRepo: string,
  expectDomain: string,
): CoordFile | null {
  const d = obj(raw);
  if (d.schema !== "portfolio-coord/1") return null;
  const repo = str(d.repo, 140);
  const domain = str(d.domain, 140)
    ?.toLowerCase()
    .replace(/^www\./, "");
  if (!repo || repo.toLowerCase() !== expectRepo.toLowerCase() || domain !== expectDomain)
    return null;
  const claims: CoordClaim[] = [];
  for (const c of arr(d.claims)) {
    const x = obj(c);
    const day = str(x.day, 10);
    if (!isKind(x.kind) || !day || !DAY.test(day)) continue;
    claims.push({
      kind: x.kind,
      url: str(x.url, 2000),
      day,
      exact: x.exact !== false,
      postId: str(x.post_id, 40) ?? (num(x.post_id) !== null ? String(num(x.post_id)) : null),
    });
  }
  return {
    repo,
    domain,
    updated: str(d.updated, 10),
    acts: arr(d.acts).filter(isKind),
    covers: arr(d.covers).filter(isKind),
    claims,
  };
}

const dayNum = (d: string) => Date.parse(d + "T00:00:00Z") / 86_400_000;

/** URLs edited by two or more engines with claims no more than `windowDays` apart. Inexact days are ignored. */
export function findEditConflicts(
  files: CoordFile[],
  domain: string,
  windowDays = 3,
): EditConflict[] {
  const byUrl = new Map<string, { repo: string; day: string }[]>();
  for (const f of files) {
    for (const c of f.claims) {
      if (c.kind !== "edit" || !c.url || !c.exact) continue;
      const key = normalizeUrl(c.url);
      const list = byUrl.get(key) ?? [];
      list.push({ repo: f.repo, day: c.day });
      byUrl.set(key, list);
    }
  }
  const out: EditConflict[] = [];
  for (const [url, list] of byUrl) {
    const repos = [...new Set(list.map((x) => x.repo))];
    if (repos.length < 2) continue;
    let close = false;
    for (let i = 0; i < list.length && !close; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (
          list[i].repo !== list[j].repo &&
          Math.abs(dayNum(list[i].day) - dayNum(list[j].day)) <= windowDays
        ) {
          close = true;
          break;
        }
      }
    }
    if (close)
      out.push({
        domain,
        url,
        repos: repos.sort(),
        days: [...new Set(list.map((x) => x.day))].sort(),
      });
  }
  return out.sort(
    (a, b) =>
      (b.days.at(-1) ?? "").localeCompare(a.days.at(-1) ?? "") || a.url.localeCompare(b.url),
  );
}

export interface PublisherResult {
  repo: string;
  state: PublisherState;
  file: CoordFile | null;
}

export function judgeDomain(
  domain: string,
  publishers: PublisherResult[],
  report: unknown,
  windowDays = 3,
): DomainCoordination {
  const files = publishers.flatMap((p) => (p.file ? [p.file] : []));
  const reasons: string[] = [];
  for (const editor of KNOWN_EDITORS) {
    const p = publishers.find((x) => x.repo.toLowerCase() === editor.toLowerCase());
    if (!p) {
      reasons.push(`${editor.split("/")[1]} edits portfolio posts but is not read for claims`);
    } else if (p.state !== "published") {
      reasons.push(`${editor.split("/")[1]} publishes no claims for ${domain} (${p.state})`);
    } else if (p.file && p.file.acts.includes("edit") && !p.file.covers.includes("edit")) {
      reasons.push(`${editor.split("/")[1]} edits ${domain} but its claims do not cover edits`);
    }
  }
  const conflicts = findEditConflicts(files, domain, windowDays);
  if (conflicts.length)
    reasons.unshift(`${conflicts.length} URL(s) edited by two engines within ${windowDays} days`);
  const r = obj(report);
  const overlaps = obj(r.overlaps);
  return {
    domain,
    publishers: publishers.map((p) => ({
      repo: p.repo,
      state: p.state,
      updated: p.file?.updated ?? null,
      claims: p.file?.claims.length ?? 0,
      covers: p.file?.covers ?? [],
      acts: p.file?.acts ?? [],
    })),
    conflicts: conflicts.slice(0, 200),
    verdict: reasons.length ? "uncoordinated" : "coordinated",
    reasons,
    overlapReport: Object.keys(r).length
      ? {
          day: str(r.day, 10),
          windowDays: num(overlaps.window_days),
          submittedByBoth: num(overlaps.submitted_by_both),
          inspectedByBoth7d: num(overlaps.inspected_by_both_7d),
          postsEditedByBoth: num(overlaps.posts_edited_by_both),
          postsEditedByBoth3d: num(overlaps.posts_edited_by_both_3d),
        }
      : null,
  };
}
