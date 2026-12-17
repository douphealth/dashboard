import { googleToken, gscSources, pickProperties } from "../searchPerformance.server";
import { bareHost } from "../intelligenceRunQuality";
import { compareQueries, DAY, pacificDay, periods, type SearchRow, type Referral } from "./model";
import { bearer, json, post, SourceError, type Bindings } from "./http.server";

export async function properties(env: Bindings) {
  let token: string | null = null,
    failed = false;
  if (env.GSC_SERVICE_ACCOUNT_JSON) {
    try {
      token = await googleToken(env.GSC_SERVICE_ACCOUNT_JSON);
    } catch {
      failed = true;
    }
  }
  const sources = gscSources(env, token);
  if (!sources.length)
    throw new SourceError(failed ? "Google sign-in failed" : "Not connected · Search Console");
  const lists = await Promise.all(
    sources.map(async (source) => {
      try {
        const data = await json<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(
          `${source.base}/webmasters/v3/sites`,
          { headers: source.headers },
        );
        return {
          source,
          urls: (data.siteEntry ?? [])
            .filter((s) => s.permissionLevel !== "siteUnverifiedUser")
            .map((s) => s.siteUrl),
        };
      } catch (e) {
        if (sources.length === 1) throw e;
        failed = true;
        return { source, urls: [] };
      }
    }),
  );
  return { map: pickProperties(lists), failed };
}
export async function readQueries(
  site: { id: string; url: string },
  listing: Awaited<ReturnType<typeof properties>>,
  now: Date,
) {
  const host = bareHost(site.url);
  const property = listing.map.get(host);
  if (!property)
    throw new SourceError(
      listing.failed
        ? "Could not read all Search Console accounts"
        : "No verified Search Console property for this site",
    );
  const { source, url } = property;
  const endpoint = `${source.base}/webmasters/v3/sites/${encodeURIComponent(url)}/searchAnalytics/query`;
  const today = pacificDay(now);
  const probe = await json<{
    metadata?: { first_incomplete_date?: string; firstIncompleteDate?: string };
    rows?: SearchRow[];
  }>(
    endpoint,
    post(
      {
        startDate: periods(now).start,
        endDate: today,
        dimensions: ["date"],
        dataState: "all",
        type: "web",
        rowLimit: 12,
      },
      source.headers,
    ),
  );
  const incomplete = probe.metadata?.first_incomplete_date ?? probe.metadata?.firstIncompleteDate;
  const validDate = (date?: string): date is string =>
    !!date &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    date <= today;
  const endDate = validDate(incomplete)
    ? new Date(Date.parse(incomplete) - DAY).toISOString().slice(0, 10)
    : probe.rows
        ?.map((r) => r.keys?.[0])
        .filter(validDate)
        .filter((d) => d < today)
        .sort()
        .at(-1);
  const { start, end, previousStart, previousEnd } = periods(now, endDate);
  const read = async (startDate: string, endDate: string, dimensions: string[]) => {
    const result = await json<{ rows?: SearchRow[] }>(
      endpoint,
      post(
        { startDate, endDate, dimensions, type: "web", dataState: "final", rowLimit: 5000 },
        source.headers,
      ),
    );
    if (!result || (result.rows !== undefined && !Array.isArray(result.rows)))
      throw new SourceError("Unexpected Search Console result");
    return result.rows ?? [];
  };
  const [recent, prior, pages] = await Promise.all([
    read(start, end, ["query"]),
    read(previousStart, previousEnd, ["query"]),
    read(start, end, ["query", "page"]),
  ]);
  return {
    results: compareQueries(site.id, host, end, recent, prior, pages),
    partial:
      !endDate || listing.failed || [recent, prior, pages].some((rows) => rows.length === 5000),
  };
}

type Tag = { propertyId: string; source: string; campaign: string };
const key = (url: string) => url.trim().toLowerCase().replace(/\/+$/, "");
/** A platform referrer alone does not identify a social account. Require a unique tagged campaign. */
export function attribution(profileUrl: string, config?: string) {
  if (!config) return;
  let tags: Record<string, Tag>;
  try {
    tags = JSON.parse(config);
  } catch {
    throw new SourceError("Invalid GA4 mapping");
  }
  if (!tags || typeof tags !== "object" || Array.isArray(tags))
    throw new SourceError("Invalid GA4 mapping");
  const matches = Object.entries(tags).filter(([url]) => key(url) === key(profileUrl));
  if (!matches.length) return;
  const tag = matches[0][1];
  if (
    matches.length !== 1 ||
    !tag ||
    !/^\d+$/.test(tag.propertyId) ||
    typeof tag.source !== "string" ||
    typeof tag.campaign !== "string" ||
    !tag.source.trim() ||
    !tag.campaign.trim() ||
    tag.campaign === "(not set)" ||
    Object.values(tags).filter(
      (t) =>
        String(t?.propertyId) === String(tag.propertyId) &&
        t?.source === tag.source &&
        t?.campaign === tag.campaign,
    ).length !== 1
  )
    throw new SourceError("GA4 needs unique per-profile source and campaign tags");
  return tag;
}
export async function gaToken(env: Bindings) {
  const sa = env.GA4_SERVICE_ACCOUNT_JSON || env.GSC_SERVICE_ACCOUNT_JSON;
  if (!sa) throw new SourceError("Not connected · GA4");
  return googleToken(sa, "https://www.googleapis.com/auth/analytics.readonly");
}
export async function referrals(
  profileUrl: string,
  tag: Tag,
  token: string,
  now: Date,
): Promise<Referral> {
  const { start, end } = periods(now);
  const exact = (fieldName: string, value: string) => ({
    filter: { fieldName, stringFilter: { matchType: "EXACT", value, caseSensitive: true } },
  });
  const data = await json<{
    rows?: { metricValues?: { value?: string }[] }[];
    metadata?: { subjectToThresholding?: boolean; dataLossFromOtherRow?: boolean };
  }>(
    `https://analyticsdata.googleapis.com/v1beta/properties/${tag.propertyId}:runReport`,
    post(
      {
        dateRanges: [{ startDate: start, endDate: end }],
        metrics: [{ name: "totalUsers" }],
        dimensionFilter: {
          andGroup: {
            expressions: [
              exact("sessionSource", tag.source),
              exact("sessionCampaignName", tag.campaign),
            ],
          },
        },
      },
      bearer(token),
    ),
  );
  const raw = data.rows?.[0]?.metricValues?.[0]?.value;
  const visitors =
    !data.metadata?.subjectToThresholding &&
    !data.metadata?.dataLossFromOtherRow &&
    raw &&
    /^\d+$/.test(raw) &&
    Number.isSafeInteger(Number(raw))
      ? Number(raw)
      : null;
  return {
    propertyId: tag.propertyId,
    profileUrl,
    visitors,
    start,
    end,
    at: now.toISOString(),
    source: tag.source,
    campaign: tag.campaign,
  };
}
