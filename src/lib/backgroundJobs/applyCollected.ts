/**
 * Merge what the email Worker collected while the app was closed into this device's data, with
 * the same rules and stable ids as the app's own collectors (see controlCenter.ts):
 * - stories and mentions go through persistCollectedItems, so they get stream-v2 ids, respect
 *   retention tombstones (an archived or pruned item never comes back) and dedupe across devices;
 * - audience readings keep their per-day ids, so a Worker copy and a device copy converge;
 * - check times are stamped with the Worker's run time, never "now", so the app skips work the
 *   Worker already did and repeats work it did not. A check the Worker could not complete (no
 *   provider key on the Worker, a refused network call) is not stamped: the app still tries.
 * Browser only (Dexie).
 */
import { db, type AudienceReading, type SEOIssue } from "@/lib/db";
import { markCloudRecordCreated, markCloudRecordDirty, queueCloudPush, writeInBackground } from "@/lib/cloudSync";
import { siteCheckCategory } from "@/lib/decisions";
import { stableBootstrapId } from "@/lib/bootstrapIdentity";
import { audienceReadingId, localScore, persistCollectedItems, pruneIntelligenceHistory } from "@/lib/controlCenter";
import { groupFeedSources } from "@/lib/intelligencePresentation";
import { isTrustedAudienceReading } from "@/lib/intelligenceQuality";
import { bareHost, isMutedCoverage, isOwnedDomainCoverage, mentionEvidenceType } from "@/lib/intelligenceRunQuality";
import { buildNicheProfiles, compileTopics, mentionIdentityRelevance } from "@/lib/intelligenceScore";
import { feedSourceEvidence } from "@/lib/trendSources";
import { beyondIndustryRetention } from "@/lib/trendRetention";
import { groupWatchTerms } from "@/lib/watchTermIdentity";
import { SITE_CHECKS, confirmedFailure, siteCheckTitle } from "./siteHealth";
import type { CollectedBundle } from "./results";

import { sameProfileUrl } from "./briefingMerge";

const at = (iso?: string) => { const t = Date.parse(iso || ""); return Number.isFinite(t) ? t : 0; };

type Incoming = Parameters<typeof persistCollectedItems>[1][number];

async function applyFeeds(bundle: CollectedBundle) {
  const feeds = bundle.feeds;
  if (!feeds && !bundle.signals?.stories?.length) return 0;
  const rows = await db.feedSources.toArray();
  // Only sources still enabled here: a source removed or paused since adds nothing.
  const sources = new Map(groupFeedSources(rows).filter((s) => s.enabled).map((s) => [s.id, s]));
  const topics = compileTopics([...sources.values()].flatMap((s) => s.topics ?? []));
  const sites = (await db.websites.toArray()).filter(s => s.status === "active");
  const profiles = buildNicheProfiles(sites);
  const payload: Incoming[] = [];
  for (const item of bundle.signals?.stories ?? []) {
    const publishedAt = item.publishedAt || item.firstSeenAt;
    if (!sites.some(s=>s.id===item.siteId) || !item.title || !item.url || beyondIndustryRetention(publishedAt)) continue;
    const dateBasis = item.publishedAt ? "published" : "discovered";
    payload.push({
      title: item.title, url: item.url, source: item.source, sourceId: "signal:" + item.siteId, discoveryProvider: item.provider,
      publishedAt, dateBasis, discoveredAt: item.firstSeenAt, summary: item.summary, verification: "topic-search", confidence: "medium",
      score: Math.min(59, localScore({ title:item.title, summary:item.summary, publishedAt, dateBasis }, topics, Date.now(), profiles)),
    });
  }
  for (const item of feeds?.items ?? []) {
    const src = sources.get(item.sourceId);
    if (!src || beyondIndustryRetention(item.publishedAt)) continue;
    const evidence = feedSourceEvidence(src);
    payload.push({
      title: item.title, url: item.url, source: item.source || src.name, sourceUrl: item.sourceUrl, sourceId: src.id, summary: item.summary,
      publishedAt: item.publishedAt, dateBasis: "published",
      score: localScore({ title: item.title, summary: item.summary, publishedAt: item.publishedAt, dateBasis: "published" }, topics, Date.now(), profiles),
      verification: evidence.verification, confidence: evidence.confidence, evidenceType: evidence.evidenceType,
      discoveredAt: item.firstSeenAt,
    });
  }
  const added = await persistCollectedItems("industry", payload);
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const [id, check] of Object.entries(feeds?.sources ?? {})) {
    if (check.error) continue;
    for (const memberId of sources.get(id)?.memberIds ?? []) {
      const row = byId.get(memberId);
      if (!row || at(row.lastCheckedAt) >= at(check.checkedAt)) continue;
      await db.feedSources.update(memberId, { lastCheckedAt: check.checkedAt, feedUrl: check.feedUrl ?? row.feedUrl, lastError: check.error ?? undefined });
      markCloudRecordDirty("feedSources", memberId);
    }
  }
  return added;
}

async function applyMentions(bundle: CollectedBundle) {
  const mentions = bundle.mentions;
  if (!mentions) return 0;
  const rows = await db.watchTerms.toArray();
  const watches = new Map(groupWatchTerms(rows).filter((w) => w.enabled).map((w) => [w.id, w]));
  const ownedHosts = [...new Set((await db.websites.toArray()).map((site) => bareHost(site.url || "")).filter(Boolean))];
  const payload: Incoming[] = [];
  for (const item of mentions.items) {
    const watch = watches.get(item.termId);
    // Today's rules decide: a rule paused or a publisher muted since the Worker ran adds nothing.
    if (!watch || item.term !== watch.term || isOwnedDomainCoverage(watch, item, ownedHosts) || isMutedCoverage(item, watch.mutedHosts)) continue;
    const publishedAt = item.publishedAt || item.fetchedAt;
    const dateBasis = item.publishedAt ? "published" as const : "discovered" as const;
    payload.push({
      title: item.title, url: item.url, alternateUrls: item.alternateUrls, source: item.source || "Publisher unavailable", sourceUrl: item.sourceUrl,
      summary: item.summary, sourceId: watch.id, matchedTerm: watch.term, publishedAt, dateBasis,
      score: localScore({ title: item.title, summary: item.summary, publishedAt, dateBasis }, [], Date.now(), [], mentionIdentityRelevance(item)),
      articleProof: item.articleProof, discoveryProvider: item.retrievalProviders.join(" · "),
      verification: item.verification, verificationReason: item.verificationReason, confidence: item.confidence,
      matchedAnchors: item.matchedAnchors, corroborationCount: item.corroborationCount,
      evidenceType: mentionEvidenceType(item.retrievalProviders),
      discoveredAt: item.firstSeenAt,
    } as Incoming);
  }
  const added = await persistCollectedItems("mention", payload);
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const [id, check] of Object.entries(mentions.terms)) {
    if (!check.checked) continue;
    for (const memberId of watches.get(id)?.memberIds ?? []) {
      const row = byId.get(memberId);
      if (!row || at(row.lastCheckedAt) >= at(check.checkedAt)) continue;
      await db.watchTerms.update(memberId, {
        lastCheckedAt: check.checkedAt, lastSuccessAt: check.checked ? check.checkedAt : row.lastSuccessAt, lastError: check.error || undefined,
        ...(check.paidUsed ? { lastPaidAt: check.checkedAt } : {}),
      });
      markCloudRecordDirty("watchTerms", memberId);
    }
  }
  return added;
}

async function applyAudience(bundle: CollectedBundle) {
  const audience = bundle.audience;
  if (!audience) return 0;
  const accounts = new Map((await db.audienceAccounts.toArray()).map((a) => [a.id, a]));
  let stored = 0;
  for (const reading of audience.readings) {
    const account = accounts.get(reading.accountId);
    // A reading taken from a URL the profile no longer has is another account's number.
    if (!account || reading.method !== "official-api" || !isTrustedAudienceReading(reading) || !sameProfileUrl(reading.sourceUrl, account.url) || at(account.identityChangedAt) > at(reading.capturedAt)) continue;
    const id = await audienceReadingId(reading);
    const existing = await db.audienceReadings.get(id);
    if (existing && at(existing.capturedAt) >= at(reading.capturedAt)) continue;
    await db.audienceReadings.put({ ...reading, id } as AudienceReading);
    markCloudRecordDirty("audienceReadings", id);
    stored++;
  }
  for (const [id, check] of Object.entries(audience.accounts)) {
    const account = accounts.get(id);
    if (!check.trusted || !account || at(account.lastCheckedAt) >= at(check.checkedAt) ||
        (check.sourceUrl && !sameProfileUrl(check.sourceUrl, account.url)) ||
        (account.identityChangedAt && (!check.sourceUrl || at(account.identityChangedAt) > at(check.checkedAt)))) continue;
    await db.audienceAccounts.update(id, {
      lastCheckedAt: check.checkedAt, lastStatus: "ok", lastEvidence: check.evidence, lastAction: check.action,
      lastError: undefined, lastSuccessAt: check.checkedAt,
    });
    markCloudRecordDirty("audienceAccounts", id);
  }
  return stored;
}

/** One technical SEO issue per site and check, opened on a confirmed failure, resolved when it passes. */
async function applySiteHealth(bundle: CollectedBundle) {
  const health = bundle.siteHealth;
  if (!health) return 0;
  let changed = 0;
  const now = new Date().toISOString();
  for (const site of Object.values(health.sites)) {
    const website = await db.websites.get(site.websiteId);
    if (!website || website.status !== "active") continue;
    for (const name of SITE_CHECKS) {
      const check = site.checks[name];
      if (!check) continue;
      const id = await stableBootstrapId("site-health-v1", `${site.websiteId}|${name}`);
      const existing = await db.seoIssues.get(id);
      if (existing && at(existing.lastValidatedAt) >= at(site.checkedAt)) continue;
      let next: SEOIssue | null = null;
      if (confirmedFailure(check)) {
        if (existing?.status === "ignored") continue;
        const evidence = `${check.detail} Confirmed by ${check.failures} unattended checks in a row since ${check.firstFailedAt ?? site.checkedAt}.`;
        next = existing
          ? { ...existing, status: existing.status === "resolved" ? "open" : existing.status, evidence, lastValidatedAt: site.checkedAt, updatedAt: now }
          : {
            // Category and title make the finding key the sweep's WordPress check shares (decisions.siteCheckKeys).
            id, websiteId: site.websiteId, title: siteCheckTitle(name), category: siteCheckCategory(name), severity: "critical",
            status: "open", url: site.url, observedAt: check.firstFailedAt ?? site.checkedAt, source: "crawl", evidence,
            validation: "Resolved automatically when a later unattended check of the site passes.",
            lastValidatedAt: site.checkedAt, createdAt: now, updatedAt: now,
          };
      } else if (check.state === "pass" && existing && (existing.status === "open" || existing.status === "in-progress")) {
        next = { ...existing, status: "resolved", evidence: `Passed on ${site.checkedAt}: ${check.detail}`, lastValidatedAt: site.checkedAt, updatedAt: now };
      }
      if (!next) continue;
      const row = next;
      await writeInBackground([db.seoIssues], () => db.seoIssues.put(row));
      // Same id on every device: a new issue only fills the cloud, never replaces the owner's copy,
      // and an automatic reopen or resolve of an issue the cloud has not received yet changes nothing there.
      if (existing) markCloudRecordDirty("seoIssues", id, "put", undefined, { background: true });
      else markCloudRecordCreated("seoIssues", id);
      changed++;
    }
  }
  return changed;
}

export async function applyCollectedResults(bundle: CollectedBundle) {
  const stories = await applyFeeds(bundle);
  const mentions = await applyMentions(bundle);
  const readings = await applyAudience(bundle);
  const issues = await applySiteHealth(bundle);
  if (stories || mentions) await pruneIntelligenceHistory().catch(() => undefined);
  queueCloudPush();
  return { stories, mentions, readings, issues };
}

