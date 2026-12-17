import type { Watch } from "./article.server";
import { json, post, safeUrl, SourceError, type Bindings } from "./http.server";
import type { Hit } from "./discovery.server";
import { pacificDay, type Demand } from "./model";
import { bareHost } from "../intelligenceRunQuality";
import type { KVLike } from "../morningBriefing.server";

export function exactTerm(watch: Watch) {
  const clean = watch.term.trim();
  if (
    !clean ||
    /[\\\r\n"*]/.test(clean) ||
    (watch.type === "name" && !watch.anchors.some((a) => a.trim()))
  )
    return;
  const term =
    watch.type === "domain"
      ? bareHost(clean)
      : watch.type === "handle"
        ? `@${clean.replace(/^@/, "")}`
        : clean;
  return term ? `"${term}"` : undefined;
}
export function allowance(value: string | undefined, ceiling = 100) {
  if (!value || !/^\d+$/.test(value)) return 0;
  return Math.max(0, Math.min(ceiling, Number(value)));
}
/** The cron is the only writer: reserve a whole batch before dispatch. Do not retry on uncertain writes. */
export async function reserve(
  kv: KVLike,
  key: "paid" | "youtube",
  limit: number,
  requested: number,
  now: Date,
) {
  if (!limit || !requested) return 0;
  const id = `signal-quota-v1:${key}`;
  const raw = await kv.get(id);
  const day = key === "youtube" ? pacificDay(now) : now.toISOString().slice(0, 10);
  const last: { day: string; used: number } = raw ? JSON.parse(raw) : { day, used: 0 };
  if (
    !last ||
    !Number.isSafeInteger(last.used) ||
    last.used < 0 ||
    typeof last.day !== "string" ||
    !/^\d{4}-\d\d-\d\d$/.test(last.day) ||
    last.day > day
  )
    throw new SourceError("Quota state unreadable · paused");
  const current = last.day === day ? last.used : 0;
  const grant = Math.min(requested, Math.max(0, limit - current));
  if (grant > 0) await kv.put(id, JSON.stringify({ day, used: current + grant }));
  return grant;
}

type Task<T> = { status_code?: number; tasks?: Array<{ status_code?: number; result?: T[] }> };
async function dfs<T>(path: string, body: Record<string, unknown>, env: Bindings) {
  if (
    env.MC_ALLOW_PAID_INTELLIGENCE !== "true" ||
    !allowance(env.MC_SIGNAL_MAX_PAID_TASKS_DAY) ||
    !env.DATAFORSEO_LOGIN ||
    !env.DATAFORSEO_PASSWORD
  )
    throw new SourceError("Paid providers off");
  const auth = btoa(`${env.DATAFORSEO_LOGIN}:${env.DATAFORSEO_PASSWORD}`);
  const out = await json<Task<T>>(
    `https://api.dataforseo.com/v3/${path}/live`,
    post([body], { Authorization: `Basic ${auth}` }),
  );
  const task = out.tasks?.[0];
  if (out.status_code === 40203 || task?.status_code === 40203)
    throw new SourceError(
      "DataForSEO cost limit reached",
      new Date(Date.parse(new Date().toISOString().slice(0, 10)) + 86_400_000).toISOString(),
    );
  if (out.status_code !== 20000 || task?.status_code !== 20000 || !Array.isArray(task.result))
    throw new SourceError("DataForSEO task not completed");
  return task.result;
}
export async function demand(
  siteId: string,
  keyword: string,
  env: Bindings,
  at: string,
): Promise<Demand> {
  const greek =
    env.MC_SIGNAL_MARKET === "GR" || (!env.MC_SIGNAL_MARKET && /[\u0370-\u03ff]/u.test(keyword));
  const terms = {
    keywords: [keyword],
    location_code: greek ? 2300 : 2840,
    language_code: greek ? "el" : "en",
  };
  const [volumes, series] = await Promise.all([
    dfs<{ keyword: string; search_volume: number | null }>(
      "keywords_data/google_ads/search_volume",
      terms,
      env,
    ),
    dfs<{
      items?: { type: string; data?: { values?: (number | null)[]; missing_data?: boolean }[] }[];
    }>(
      "keywords_data/google_trends/explore",
      { ...terms, time_range: "past_30_days", item_types: ["google_trends_graph"] },
      env,
    ),
  ]);
  const volume = volumes.find(
    (v) => v.keyword?.trim().toLowerCase() === keyword.trim().toLowerCase(),
  )?.search_volume;
  const points = (series[0]?.items?.find((i) => i.type === "google_trends_graph")?.data ?? [])
    .filter((p) => !p.missing_data)
    .map((p) => p.values?.[0])
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100);
  return {
    siteId,
    keyword,
    at,
    market: greek ? "GR" : "US",
    volume:
      typeof volume === "number" && Number.isSafeInteger(volume) && volume >= 0 ? volume : null,
    interest: points.length
      ? Math.round(points.slice(-7).reduce((a, b) => a + b, 0) / Math.min(points.length, 7))
      : null,
  };
}
export async function backlinks(target: string, env: Bindings): Promise<Hit[]> {
  const host = bareHost(target);
  if (!host || !host.includes(".")) throw new SourceError("No target domain");
  const results = await dfs<{
    items?: {
      url_from: string;
      url_to: string;
      page_from_title?: string;
      anchor?: string;
      is_lost?: boolean;
      first_seen?: string;
    }[];
  }>(
    "backlinks/backlinks",
    {
      target: host,
      mode: "one_per_domain",
      backlinks_status_type: "live",
      limit: 20,
      order_by: ["first_seen,desc"],
      include_subdomains: true,
    },
    env,
  );
  return (results[0]?.items ?? [])
    .filter(
      (i) =>
        !i.is_lost &&
        safeUrl(i.url_from) &&
        (bareHost(i.url_to) === host || bareHost(i.url_to).endsWith("." + host)),
    )
    .map((i) => ({
      title: i.page_from_title || `Link from ${bareHost(i.url_from)}`,
      url: i.url_from,
      source: bareHost(i.url_from),
      summary: `Backlink reported to ${host}${i.first_seen ? ` · first seen by DataForSEO ${i.first_seen}` : ""}${i.anchor ? ` · ${i.anchor}` : ""}`,
    }));
}
