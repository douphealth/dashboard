/**
 * Unattended site health: turn one public probe of a portfolio site into pass / fail / unknown
 * checks, and decide when a failure is real enough to report. Pure and Worker-safe.
 *
 * Only what the probe can prove counts as a failure: a 5xx or 404/410 homepage, a noindex on
 * the homepage, or a robots.txt that blocks every crawler. A timeout, a refused connection or a
 * Cloudflare challenge (bots are often challenged) is "unknown", never "down". A failure is
 * reported only after two consecutive probes agree, so one blip never raises an alert.
 */
import type { WpProbe } from "@/lib/wpProbe";
import { bareHost } from "@/lib/intelligenceRunQuality";
import type { SiteCheck, SiteCheckName, SiteHealth } from "./results";

export const SITE_CHECKS: readonly SiteCheckName[] = ["homepage", "noindex", "robots"];
/** Consecutive failing probes before an alert is raised. */
export const CONFIRMING_FAILURES = 2;

type Verdict = { state: SiteCheck["state"]; detail: string };

function homepageVerdict(probe: WpProbe): Verdict {
  if (probe.status === null) return { state: "unknown", detail: probe.error || "No answer from the homepage." };
  const status = probe.status;
  const cloudflare = /cloudflare/i.test(probe.server || "");
  if (status === 429 || status === 401 || status === 403 || (cloudflare && status === 503))
    return { state: "unknown", detail: `Homepage answered HTTP ${status} (a bot challenge or rate limit, not proof it is down).` };
  if (status >= 500 || status === 404 || status === 410) return { state: "fail", detail: `Homepage returned HTTP ${status}.` };
  if (status >= 200 && status < 400) return { state: "pass", detail: `Homepage answered HTTP ${status}.` };
  return { state: "unknown", detail: `Homepage answered HTTP ${status}.` };
}

export function probeVerdicts(probe: WpProbe): Record<SiteCheckName, Verdict> {
  const homepage = homepageVerdict(probe);
  // Without a real homepage (challenge page, error) its meta tags and robots.txt prove nothing.
  if (homepage.state !== "pass") {
    const unknown = { state: "unknown" as const, detail: "Not checked: the homepage could not be read." };
    return { homepage, noindex: unknown, robots: unknown };
  }
  const noindex: Verdict = probe.noindex
    ? { state: "fail", detail: "The homepage tells search engines not to index it (noindex)." }
    : { state: "pass", detail: "The homepage can be indexed." };
  // Only a 404 or 410 proves there is no robots.txt; a failed fetch, 5xx or refusal proves nothing.
  const r = probe.robots;
  const unreadable = !r || (!r.found && r.status !== undefined && r.status !== 404 && r.status !== 410);
  const robots: Verdict = !r || unreadable
    ? { state: "unknown", detail: r?.status ? `robots.txt could not be read (HTTP ${r.status}).` : "robots.txt could not be read." }
    : r.found && r.blocksAll === true
      ? { state: "fail", detail: "robots.txt blocks every crawler (Disallow: /)." }
      : { state: "pass", detail: r.found ? "robots.txt allows crawling." : "No robots.txt (crawling allowed)." };
  return { homepage, noindex, robots };
}

/** Fold a new probe into the site's history. An unknown result neither confirms nor clears a failure. */
export function nextSiteHealth(
  site: { id: string; name: string; url: string },
  probe: WpProbe,
  previous: SiteHealth | undefined,
  now: Date,
): SiteHealth {
  const verdicts = probeVerdicts(probe);
  const at = now.toISOString();
  const checks = {} as Record<SiteCheckName, SiteCheck>;
  for (const name of SITE_CHECKS) {
    const before = previous?.checks?.[name];
    const verdict = verdicts[name];
    if (verdict.state === "fail") {
      const failures = (before?.failures ?? 0) + 1;
      checks[name] = { state: "fail", detail: verdict.detail, failures, firstFailedAt: failures === 1 ? at : before?.firstFailedAt ?? at };
    } else if (verdict.state === "pass") checks[name] = { state: "pass", detail: verdict.detail, failures: 0 };
    else checks[name] = { state: "unknown", detail: verdict.detail, failures: before?.failures ?? 0, firstFailedAt: before?.firstFailedAt };
  }
  return { websiteId: site.id, name: site.name, url: site.url, host: bareHost(site.url), checkedAt: at, checks };
}

/** A failure two probes in a row agree on. */
export const confirmedFailure = (check: SiteCheck | undefined) => !!check && check.state === "fail" && check.failures >= CONFIRMING_FAILURES;

/** A site that failed once is probed again soon (not a day later) to confirm or clear it. */
export const needsConfirmation = (health: SiteHealth | undefined, now: number, afterMs = 60 * 60_000) =>
  !!health && SITE_CHECKS.some((name) => health.checks[name]?.state === "fail" && health.checks[name].failures < CONFIRMING_FAILURES) &&
  now - Date.parse(health.checkedAt) >= afterMs;

const CHECK_TITLE: Record<SiteCheckName, string> = {
  homepage: "Homepage is not loading",
  noindex: "Homepage is set to noindex",
  robots: "robots.txt blocks all crawlers",
};
export const siteCheckTitle = (name: SiteCheckName) => CHECK_TITLE[name];

/** Confirmed failures as short lines: "GearUpToFit: homepage is noindex". */
export function siteHealthAlerts(sites: readonly SiteHealth[]): { label: string; detail?: string; tone: "red" }[] {
  const out: { label: string; detail?: string; tone: "red" }[] = [];
  for (const site of [...sites].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const name of SITE_CHECKS) {
      const check = site.checks[name];
      if (!confirmedFailure(check)) continue;
      out.push({ label: `${site.name || site.host}: ${CHECK_TITLE[name].charAt(0).toLowerCase()}${CHECK_TITLE[name].slice(1)}`, detail: check.detail, tone: "red" });
    }
  }
  return out;
}
