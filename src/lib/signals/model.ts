import type { StreamItemGroup } from "../intelligencePresentation";
import type { NicheProfile, CompiledTopics } from "../intelligenceScore";
import { scoreStory } from "../intelligenceScore";
import {
  relevanceTokens,
  publisherHost,
  canonicalWebUrl,
  stripPublisherSuffix,
} from "../intelligenceQuality";
import { bareHost } from "../intelligenceRunQuality";

export const DAY = 86_400_000;
export type SearchRow = {
  keys?: string[];
  impressions?: number;
  position?: number;
  clicks?: number;
};
export type Opportunity = {
  siteId: string;
  host: string;
  query: string;
  page?: string;
  position: number;
  impressions: number;
  weeklyBaseline: number | null;
  growth: number | null;
  end: string;
};
export type Check = {
  provider: string;
  subject: string;
  attempted: string;
  success?: string;
  error?: string;
  count?: number;
  retryAt?: string;
  partial?: boolean;
  scope: "trends" | "mentions" | "audience";
};
export type Demand = {
  siteId: string;
  keyword: string;
  volume: number | null;
  interest: number | null;
  at: string;
  market: string;
};
export type Referral = {
  propertyId?: string;
  profileUrl: string;
  visitors: number | null;
  start: string;
  end: string;
  at: string;
  source: string;
  campaign: string;
};
export type Discovery = {
  siteId: string;
  title: string;
  source: string;
  provider: string;
  url: string;
  publishedAt: string;
  summary?: string;
  firstSeenAt: string;
};
export type Desk = {
  at: string;
  checks: Record<string, Check>;
  queries: Record<string, Opportunity[]>;
  demand: Record<string, Demand>;
  traffic: Record<string, Referral>;
  stories: Discovery[];
  startedAt: string;
};
export type ArticleProof = {
  checkedAt: string;
  sentence?: string;
  linked: boolean | null;
  tone: "positive" | "negative" | "question" | "neutral" | "unknown";
  outcome: "body" | "link-only" | "not-found" | "unavailable";
  target?: string;
  reason?: string;
  origin?: "publisher" | "post";
};
export type Engagement = {
  sample: number;
  views?: number;
  likes?: number;
  reposts?: number;
  impressions?: number;
};
export function newDesk(at: string): Desk {
  return { at, startedAt: at, checks: {}, queries: {}, demand: {}, traffic: {}, stories: [] };
}
export const pacificDay = (now: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(now);
export function periods(now: Date, finalizedEnd?: string) {
  // Without a confirmed reporting boundary, use a conservative three-day lag.
  const day = finalizedEnd || pacificDay(now);
  const iso = (offset: number) =>
    new Date(Date.parse(day) - offset * DAY).toISOString().slice(0, 10);
  const lag = finalizedEnd ? 0 : 3;
  return {
    start: iso(lag + 6),
    end: iso(lag),
    previousStart: iso(lag + 34),
    previousEnd: iso(lag + 7),
  };
}

export function compareQueries(
  siteId: string,
  host: string,
  end: string,
  current: SearchRow[],
  previous: SearchRow[],
  pages: SearchRow[],
): Opportunity[] {
  const prior = new Map(previous.map((row) => [row.keys?.[0], row.impressions]));
  const best = new Map<string, { page: string; impressions: number }>();
  for (const row of pages) {
    const [query, page] = row.keys || [];
    if (
      !query ||
      !page ||
      !/^https?:\/\//i.test(page) ||
      bareHost(page) !== host ||
      !(Number(row.impressions) > 0)
    )
      continue;
    if ((best.get(query)?.impressions ?? 0) < row.impressions!)
      best.set(query, { page, impressions: row.impressions! });
  }
  return current
    .flatMap((row) => {
      const query = row.keys?.[0]?.trim();
      const { impressions, position } = row;
      if (
        !query ||
        typeof impressions !== "number" ||
        !Number.isSafeInteger(impressions) ||
        impressions < 1 ||
        typeof position !== "number" ||
        !Number.isFinite(position) ||
        position < 8 ||
        position > 30
      )
        return [];
      const baseline = prior.get(query);
      const weeklyBaseline =
        typeof baseline === "number" && Number.isFinite(baseline) && baseline >= 0
          ? baseline / 4
          : null;
      // Search Console suppresses private/low-volume terms. An absent baseline is not zero.
      const growth =
        weeklyBaseline !== null && weeklyBaseline > 0
          ? (impressions - weeklyBaseline) / weeklyBaseline
          : null;
      if (weeklyBaseline !== null && weeklyBaseline >= impressions) return [];
      return [
        {
          siteId,
          host,
          query,
          position,
          impressions,
          weeklyBaseline,
          growth,
          end,
          page: best.get(query)?.page,
        },
      ];
    })
    .sort((a, b) => opportunityScore(b) - opportunityScore(a))
    .slice(0, 35);
}
export function opportunityScore(q: Opportunity) {
  const gain = q.impressions - (q.weeklyBaseline ?? q.impressions);
  return (
    (gain > 0 ? 100 : 0) +
    Math.log1p(gain) * 6 +
    Math.min(q.growth ?? 0, 5) * 4 +
    Math.log1p(q.impressions) +
    (30 - q.position) / 8
  );
}
export function freshQueries(desk?: Desk, now = Date.now()) {
  return Object.values(desk?.queries ?? {})
    .flat()
    .filter((q) => {
      const age = now - Date.parse(q.end);
      return age >= 0 && age < 6 * DAY;
    })
    .sort((a, b) => opportunityScore(b) - opportunityScore(a));
}

export type Decision = {
  siteId?: string;
  site?: string;
  queries: Opportunity[];
  demand?: Demand;
  action: "Update post" | "Write new post" | "Ignore";
  topic: string;
  page?: string;
  reason: string;
  outlets: number;
  newOutlets: number;
  baseline: number | null;
  urls: string[];
};
export type EventStory = StreamItemGroup & { decision: Decision };
const words = (s: string) => new Set(relevanceTokens(s));
function supports(title: Set<string>, keyword: string) {
  const keys = [...words(keyword)];
  return (
    keys.length > 0 && (keys.length > 1 || keys[0].length >= 7) && keys.every((k) => title.has(k))
  );
}

/** Non-destructive grouping. Keep each article's id, status and source filter membership. */
export function rankEvents(
  rows: StreamItemGroup[],
  topics: CompiledTopics,
  profiles: NicheProfile[],
  desk?: Desk,
  now = Date.now(),
): EventStory[] {
  const queries = freshQueries(desk, now);
  const demands = Object.values(desk?.demand ?? {}).filter((d) => now - Date.parse(d.at) < 3 * DAY);
  const groups: {
    members: StreamItemGroup[];
    terms: Set<string>;
    numbers: string;
    time: number;
  }[] = [];
  const byTerm = new Map<string, number[]>();
  for (const row of [...rows].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))) {
    const title =
        /news\.google\.com/.test(row.url) ||
        row.title.toLowerCase().endsWith(" - " + row.source.toLowerCase())
          ? stripPublisherSuffix(row.title)
          : row.title,
      terms = words(title);
    const numbers = (title.match(/\d+(?:[.,]\d+)?/g) || []).sort().join(",");
    const time =
      row.dateBasis === "published"
        ? Date.parse(row.publishedAt)
        : row.discoveryProvider === "GDELT"
          ? Date.parse(row.discoveredAt)
          : NaN;
    const matches = new Map<number, number>();
    if (terms.size >= 4 && Number.isFinite(time))
      for (const t of terms) {
        for (const id of byTerm.get(t) ?? []) {
          const g = groups[id];
          if (
            row.status !== g.members[0].status ||
            g.numbers !== numbers ||
            Math.abs(g.time - time) > 8 * DAY
          )
            continue;
          matches.set(id, (matches.get(id) ?? 0) + 1);
        }
      }
    const match = [...matches].find(
      ([id, common]) => common >= 4 && (2 * common) / (terms.size + groups[id].terms.size) >= 0.78,
    );
    if (match) {
      groups[match[0]].members.push(row);
      continue;
    }
    const id = groups.push({ members: [row], terms, numbers, time }) - 1;
    if (Number.isFinite(time))
      for (const t of terms) {
        const ids = byTerm.get(t) ?? [];
        ids.push(id);
        byTerm.set(t, ids);
      }
  }
  return groups.map(({ members }) => {
    const lead = members[0],
      hosts = new Map<string, number>();
    for (const m of members) {
      const t = Date.parse(m.dateBasis === "published" ? m.publishedAt : m.discoveredAt);
      const host = publisherHost(m);
      if (
        host &&
        !["news.google.com", "bing.com", "www.bing.com"].includes(host) &&
        (m.dateBasis === "published" || m.discoveryProvider === "GDELT") &&
        t <= now &&
        t > now - 8 * DAY
      )
        hosts.set(host, Math.min(t, hosts.get(host) ?? Infinity));
    }
    const newOutlets = [...hosts.values()].filter((t) => t > now - DAY).length;
    const fullHistory = now - Date.parse(desk?.startedAt ?? "") >= 8 * DAY;
    const baseline = fullHistory ? (hosts.size - newOutlets) / 7 : null;
    const velocity = baseline === null ? 0 : Math.min(12, (newOutlets / Math.max(baseline, 1)) * 3);
    const raw = scoreStory(lead, { topics, profiles }, now);
    const target = raw.sites[0];
    const title = words(lead.title);
    const supporting = queries.filter(
      (q) => (!target || target.websiteId === q.siteId) && supports(title, q.query),
    );
    const demand = demands.find(
      (d) => (!target || d.siteId === target.websiteId) && supports(title, d.keyword),
    );
    const siteId = target?.websiteId ?? supporting[0]?.siteId ?? demand?.siteId;
    const relevant = supporting.filter((q) => q.siteId === siteId).slice(0, 3);
    const paid = demand?.siteId === siteId ? demand : undefined;
    const hasDemand =
      !!siteId &&
      (relevant.some((q) => q.weeklyBaseline !== null) ||
        (paid?.volume ?? 0) > 0 ||
        (paid?.interest ?? 0) > 0);
    const page = relevant.find((q) => q.page)?.page;
    const action = !hasDemand ? "Ignore" : page ? "Update post" : "Write new post";
    const reason = !siteId
      ? "No matching site"
      : hasDemand
        ? relevant.length
          ? "Search Console impressions"
          : "Measured keyword demand"
        : paid?.volume === 0 && !(paid?.interest ?? 0)
          ? "Interesting, not actionable · no measured volume"
          : "Interesting, not actionable · demand unconfirmed";
    const score = Math.min(
      hasDemand ? 100 : 59,
      Math.round(raw.score * 0.7 + Math.min(18, hosts.size * 2) + velocity + (hasDemand ? 19 : 0)),
    );
    const ids = members.flatMap((m) => m.memberIds);
    return {
      ...lead,
      score,
      memberIds: ids,
      duplicateCount: ids.length - 1,
      decision: {
        siteId,
        site: profiles.find((p) => p.websiteId === siteId)?.name,
        queries: relevant,
        demand: paid,
        action,
        topic: relevant[0]?.query ?? paid?.keyword ?? lead.title,
        page,
        reason,
        outlets: hosts.size,
        newOutlets,
        baseline,
        urls: [...new Set(members.map((m) => canonicalWebUrl(m.url)))],
      },
    };
  });
}

export function displayMention(item: StreamItemGroup): StreamItemGroup {
  return item.articleProof?.outcome === "body" && item.articleProof.sentence
    ? item
    : {
        ...item,
        confidence: "low",
        verification: "search-only",
        verificationReason: item.articleProof?.reason || "Discovery only · body unconfirmed",
      };
}
