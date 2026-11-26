import { db, type WatchTerm, type Website } from "./db";
import { markCloudRecordDirty } from "./cloudSync";
import { normalizeIntelText } from "./intelligenceQuality";
import { stableBootstrapId } from "./bootstrapIdentity";
import { seedPreferenceId } from "./bootstrapPreferences";
import { domainStem } from "./intelligenceRunQuality";

type WatchConfiguration = Pick<WatchTerm, "term" | "type" | "anchors" | "negatives">;

/** Compare only equivalent identity rules. Different anchors/exclusions stay separate. */
export function watchIdentityKey(watch: WatchConfiguration): string {
  let term = normalizeIntelText(watch.term);
  if (watch.type === "domain")
    term = term
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split(/[/?#]/)[0]
      .replace(/\.$/, "");
  if (watch.type === "handle") term = term.replace(/^@/, "");
  const phrases = (values: string[] = []) =>
    [...new Set(values.map(normalizeIntelText).filter(Boolean))].sort();
  return JSON.stringify([watch.type, term, phrases(watch.anchors), phrases(watch.negatives)]);
}

export function watchSubjectKey(watch: Pick<WatchTerm, "term" | "type">): string {
  return watchIdentityKey({ ...watch, anchors: [], negatives: [] });
}

export type WatchTermGroup = WatchTerm & { records: WatchTerm[]; memberIds: string[] };

/** Non-destructive view: retain every saved row and every source ID. */
export function groupWatchTerms(records: WatchTerm[]): WatchTermGroup[] {
  const groups = new Map<string, WatchTerm[]>();
  for (const record of records) {
    // A paused rule is a different user preference; never silently re-enable it.
    const key = `${watchIdentityKey(record)}:${record.enabled ? "enabled" : "paused"}`;
    const members = groups.get(key) || [];
    members.push(record);
    groups.set(key, members);
  }
  return [...groups.values()]
    .map((members) => {
      const ordered = [...members].sort((a, b) => a.id.localeCompare(b.id));
      const latest = [...ordered].sort((a, b) =>
        (b.lastCheckedAt || "").localeCompare(a.lastCheckedAt || ""),
      )[0];
      return {
        ...ordered[0],
        lastCheckedAt: latest.lastCheckedAt,
        lastError: latest.lastError,
        lastSuccessAt: ordered
          .map((row) => row.lastSuccessAt)
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(-1),
        records: ordered,
        memberIds: ordered.map((row) => row.id),
      };
    })
    .sort((a, b) => a.term.localeCompare(b.term) || a.id.localeCompare(b.id));
}

export async function deterministicWatchId(watch: WatchConfiguration): Promise<string> {
  return stableBootstrapId("watch-v1", watchIdentityKey(watch));
}

/** Serializes same-device tabs; stable IDs also converge independently seeded devices. */
async function insertWatchTerm(
  input: Omit<WatchTerm, "id">,
  id: string,
  preserveExistingSubject: boolean,
) {
  const identity = watchIdentityKey(input);
  // Starter rules must respect a user's existing anchors, exclusions and pause
  // choice for the same identity. Manual adds still compare the full rule.
  const subject = watchSubjectKey(input);
  const rows = (await db.watchTerms.toArray()).sort((a, b) => a.id.localeCompare(b.id));
  const existing =
    rows.find((row) => watchIdentityKey(row) === identity) ||
    (preserveExistingSubject ? rows.find((row) => watchSubjectKey(row) === subject) : undefined);
  if (existing) return { record: existing, created: false };
  // Editing a rule intentionally retains its ID and historical references.
  // If that ID was derived from this now-new configuration, choose a stable
  // free suffix inside the transaction instead of overwriting the edited rule.
  const occupied = new Set(rows.map((row) => row.id));
  let availableId = id;
  for (let suffix = 2; occupied.has(availableId); suffix++) availableId = `${id}-${suffix}`;
  const record: WatchTerm = { ...input, id: availableId };
  await db.watchTerms.add(record);
  return { record, created: true };
}

export async function ensureWatchTerm(input: Omit<WatchTerm, "id">) {
  // Complete crypto work before entering the IndexedDB transaction.
  const id = await deterministicWatchId(input);
  const result = await db.transaction("rw", db.watchTerms, () => insertWatchTerm(input, id, false));
  if (result.created) markCloudRecordDirty("watchTerms", result.record.id);
  return result;
}

/** Starter rules respect both customized subjects and durable removal intent. */
export async function ensureSeededWatchTerm(input: Omit<WatchTerm, "id">): Promise<boolean> {
  const [id, preferenceId] = await Promise.all([
    deterministicWatchId(input),
    seedPreferenceId("watchTerms", watchSubjectKey(input)),
  ]);
  const result = await db.transaction("rw", db.watchTerms, db.settings, async () => {
    if ((await db.settings.get(preferenceId))?.bootstrapSeedPreference?.dismissed) return null;
    return insertWatchTerm(input, id, true);
  });
  if (result?.created) markCloudRecordDirty("watchTerms", result.record.id);
  return Boolean(result?.created);
}

function hostOfSite(url: string): string {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Starter domain rules follow the website inventory (plus a fallback list for a
 * device whose websites have not loaded yet). The rule identity stays
 * {domain, no anchors, no exclusions}, so existing devices keep their IDs;
 * aliases and websiteId are recall metadata backfilled in place.
 */
export async function ensurePortfolioWatchTerms(
  websites: Array<Pick<Website, "id" | "name" | "url" | "status">>,
  fallbackDomains: readonly string[] = [],
): Promise<boolean> {
  const seeds = new Map<string, { websiteId?: string; aliases?: string[] }>();
  const archived = new Set<string>();
  for (const site of websites) {
    const host = hostOfSite(site.url);
    if (!host) continue;
    if (site.status === "archived") {
      archived.add(host);
      continue;
    }
    if (seeds.has(host)) continue;
    const name = (site.name || "").trim();
    // A generic stem (too short to search alone) gets no spoken-name alias.
    const useAlias = Boolean(domainStem(host)) && name && normalizeIntelText(name) !== host;
    seeds.set(host, { websiteId: site.id, aliases: useAlias ? [name] : [] });
  }
  for (const domain of fallbackDomains) {
    const host = hostOfSite(domain);
    if (host && !seeds.has(host) && !archived.has(host)) seeds.set(host, {});
  }
  let changed = false;
  for (const [term, meta] of seeds) {
    const input: Omit<WatchTerm, "id"> = {
      term,
      type: "domain",
      anchors: [],
      negatives: [],
      enabled: true,
      createdAt: new Date().toISOString(),
      ...(meta.websiteId ? { websiteId: meta.websiteId, aliases: meta.aliases } : {}),
    };
    changed = (await ensureSeededWatchTerm(input)) || changed;
    if (!meta.websiteId) continue;
    const subject = watchSubjectKey(input);
    const patched = await db.transaction("rw", db.watchTerms, async () => {
      const ids: string[] = [];
      for (const row of await db.watchTerms.toArray()) {
        if (watchSubjectKey(row) !== subject) continue;
        if (row.aliases !== undefined && row.websiteId !== undefined) continue;
        await db.watchTerms.update(row.id, {
          aliases: row.aliases ?? meta.aliases,
          websiteId: row.websiteId ?? meta.websiteId,
        });
        ids.push(row.id);
      }
      return ids;
    });
    patched.forEach((id) => markCloudRecordDirty("watchTerms", id));
    changed = changed || patched.length > 0;
  }
  return changed;
}
