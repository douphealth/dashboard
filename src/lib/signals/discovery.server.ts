import type { RawItem } from "../controlCenter.server";
import { bareHost } from "../intelligenceRunQuality";
import { DAY } from "./model";
import { bearer, json, post, safeUrl, SourceError, type Bindings } from "./http.server";

export type Hit = RawItem & { body?: string; videoId?: string };
export const networks = ["GDELT", "Hacker News", "Reddit", "Bluesky", "YouTube videos"] as const;
export type Network = (typeof networks)[number];
type Secrets = { reddit?: Promise<string>; bluesky?: Promise<string> };
export function configured(provider: Network, env: Bindings) {
  switch (provider) {
    case "Reddit":
      return !!(env.REDDIT_CLIENT_ID && env.REDDIT_CLIENT_SECRET && env.REDDIT_USER_AGENT);
    case "Bluesky":
      return !!(env.BLUESKY_IDENTIFIER && env.BLUESKY_APP_PASSWORD);
    case "YouTube videos":
      return !!env.YOUTUBE_API_KEY;
    default:
      return true;
  }
}
function iso(value?: string | number) {
  if (value == null) return;
  const time =
    typeof value === "number"
      ? value * 1000
      : Date.parse(
          value.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"),
        );
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}
const clean = (s?: string) =>
  String(s ?? "")
    .replace(/<[^>]{1,400}>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2500);
function list<T>(values?: T[]) {
  if (!Array.isArray(values)) throw new SourceError("Incomplete provider response");
  return values.slice(0, 15);
}
async function redditToken(env: Bindings) {
  const creds = btoa(`${env.REDDIT_CLIENT_ID}:${env.REDDIT_CLIENT_SECRET}`);
  const auth = await json<{ access_token?: string }>("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: { Authorization: `Basic ${creds}`, "User-Agent": env.REDDIT_USER_AGENT! },
    body: new URLSearchParams({ grant_type: "client_credentials" }),
  });
  if (!auth.access_token) throw new SourceError("Reddit app access unavailable");
  return auth.access_token;
}
async function blueskyToken(env: Bindings) {
  const auth = await json<{ accessJwt?: string }>(
    "https://bsky.social/xrpc/com.atproto.server.createSession",
    post({ identifier: env.BLUESKY_IDENTIFIER, password: env.BLUESKY_APP_PASSWORD }),
  );
  if (!auth.accessJwt) throw new SourceError("Bluesky app access unavailable");
  return auth.accessJwt;
}

export async function discover(
  provider: Network,
  term: string,
  env: Bindings,
  now: Date,
  watch: boolean,
  secrets: Secrets = {},
): Promise<Hit[]> {
  if (!configured(provider, env)) throw new SourceError("Not connected");
  const raw = term.replace(/["\\\r\n]/g, " ").trim(),
    query = `"${raw}"`;
  if (!raw) throw new SourceError("Missing subject");
  const since = new Date(now.getTime() - (watch ? 30 : 8) * DAY);
  let rows: Hit[];
  if (provider === "GDELT") {
    const p = new URLSearchParams({
      query,
      mode: "artlist",
      format: "json",
      maxrecords: "15",
      timespan: watch ? "30d" : "8d",
      sort: "datedesc",
    });
    const res = await json<{ articles?: { title: string; url: string; seendate: string }[] }>(
      `https://api.gdeltproject.org/api/v2/doc/doc?${p}`,
    );
    // GDELT "seendate" is the indexer's first sighting, not a publication timestamp.
    rows = list(res.articles).map((a) => ({
      title: clean(a.title),
      url: a.url,
      source: bareHost(a.url),
    }));
  } else if (provider === "Hacker News") {
    const p = new URLSearchParams({
      query: raw,
      hitsPerPage: "15",
      tags: watch ? "(story,comment)" : "story",
      numericFilters: `created_at_i>${Math.floor(+since / 1000)}`,
    });
    const res = await json<{
      hits?: {
        objectID: string;
        url?: string;
        title?: string;
        story_title?: string;
        story_text?: string;
        comment_text?: string;
        created_at: string;
      }[];
    }>(`https://hn.algolia.com/api/v1/search_by_date?${p}`);
    rows = list(res.hits).map((a) => {
      const body = clean(a.comment_text || a.story_text);
      const url = `https://news.ycombinator.com/item?id=${encodeURIComponent(a.objectID)}`;
      return {
        title: clean(a.title || a.story_title || body),
        url,
        summary: body,
        body: body || undefined,
        source: "Hacker News",
        publishedAt: iso(a.created_at),
      };
    });
  } else if (provider === "Reddit") {
    const token = await (secrets.reddit ??= redditToken(env));
    const p = new URLSearchParams({
      q: query,
      sort: "new",
      t: watch ? "month" : "week",
      limit: "15",
      raw_json: "1",
      type: "link",
    });
    const res = await json<{
      data?: {
        children?: {
          data: {
            title: string;
            permalink: string;
            selftext: string;
            created_utc: number;
            subreddit: string;
          };
        }[];
      };
    }>(`https://oauth.reddit.com/search?${p}`, {
      headers: { ...bearer(token), "User-Agent": env.REDDIT_USER_AGENT! },
    });
    rows = list(res.data?.children)
      .filter((r) => r.data.permalink?.startsWith("/r/"))
      .map(({ data: r }) => ({
        title: clean(r.title),
        url: `https://www.reddit.com${r.permalink}`,
        summary: clean(r.selftext),
        body: r.selftext,
        source: `Reddit · r/${r.subreddit}`,
        publishedAt: iso(r.created_utc),
      }));
  } else if (provider === "Bluesky") {
    const token = await (secrets.bluesky ??= blueskyToken(env));
    const p = new URLSearchParams({
      q: query,
      sort: "latest",
      limit: "15",
      since: since.toISOString(),
    });
    const res = await json<{
      posts?: {
        uri: string;
        author: { handle: string; did: string };
        record: { text: string; createdAt: string };
      }[];
    }>(`https://bsky.social/xrpc/app.bsky.feed.searchPosts?${p}`, { headers: bearer(token) });
    rows = list(res.posts)
      .filter((a) => a.record?.text && a.author?.did && /^at:\/\//.test(a.uri))
      .map((a) => ({
        title: clean(a.record.text).slice(0, 155),
        url: `https://bsky.app/profile/${encodeURIComponent(a.author.did)}/post/${encodeURIComponent(a.uri.split("/").at(-1)!)}`,
        source: `Bluesky · @${a.author.handle}`,
        body: a.record.text,
        publishedAt: iso(a.record.createdAt),
      }));
  } else {
    const p = new URLSearchParams({
      part: "snippet",
      q: raw,
      type: "video",
      order: "date",
      publishedAfter: since.toISOString(),
      maxResults: "10",
      key: env.YOUTUBE_API_KEY!,
    });
    const res = await json<{
      items?: {
        id: { videoId: string };
        snippet: { title: string; description: string; channelTitle: string; publishedAt: string };
      }[];
    }>(`https://www.googleapis.com/youtube/v3/search?${p}`);
    rows = list(res.items)
      .filter((i) => !!i.id?.videoId)
      .map((i) => ({
        title: clean(i.snippet.title),
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(i.id.videoId)}`,
        videoId: i.id.videoId,
        source: `YouTube · ${i.snippet.channelTitle}`,
        summary: clean(i.snippet.description),
        publishedAt: iso(i.snippet.publishedAt),
      }));
  }
  return rows
    .filter(
      (r) =>
        r.title &&
        safeUrl(r.url) &&
        (!r.publishedAt ||
          (Date.parse(r.publishedAt) >= +since && Date.parse(r.publishedAt) <= +now + 300000)),
    )
    .map((r) => ({ ...r, title: r.title.slice(0, 300), summary: r.summary?.slice(0, 550) }));
}

/** YouTube has no global comment search. Query actual threads for a matching video only. */
export async function youtubeComments(videoId: string, term: string, key: string): Promise<Hit[]> {
  const p = new URLSearchParams({
    part: "snippet",
    videoId,
    searchTerms: term,
    order: "time",
    textFormat: "plainText",
    maxResults: "15",
    key,
  });
  const data = await json<{
    items?: {
      snippet: {
        videoId: string;
        topLevelComment: { id: string; snippet: { textDisplay: string; publishedAt: string } };
      };
    }[];
  }>(`https://www.googleapis.com/youtube/v3/commentThreads?${p}`);
  return list(data.items)
    .filter((r) => r.snippet?.videoId === videoId)
    .map((r) => {
      const comment = r.snippet.topLevelComment;
      return {
        title: clean(comment.snippet.textDisplay).slice(0, 160),
        body: comment.snippet.textDisplay,
        source: "YouTube comment",
        publishedAt: iso(comment.snippet.publishedAt),
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&lc=${encodeURIComponent(comment.id)}`,
      };
    });
}
