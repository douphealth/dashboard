import type { Engagement } from "./model";
import { json, bearer, problem, SourceError } from "./http.server";
import { measuredCount } from "../audienceEvidence";

export async function collectEngagement(read: () => Promise<Engagement>) {
  try {
    return { engagement: await read() };
  } catch (e) {
    return { engagementError: problem(e) };
  }
}
const total = (values: unknown[]) => {
  const counts = values.map(measuredCount);
  if (!counts.length || counts.some((c) => c === null))
    throw new SourceError("No complete public metrics");
  return (counts as number[]).reduce((s, c) => s + c, 0);
};
export async function youtubeViews(
  channel: string,
  uploads: string,
  key: string,
): Promise<Engagement> {
  const params = new URLSearchParams({
    playlistId: uploads,
    key,
    part: "contentDetails",
    maxResults: "5",
  });
  const data = await json<{ items?: { contentDetails?: { videoId?: string } }[] }>(
    `https://www.googleapis.com/youtube/v3/playlistItems?${params}`,
  );
  const ids = [
    ...new Set(
      (data.items ?? []).map((i) => i.contentDetails?.videoId).filter((id): id is string => !!id),
    ),
  ].slice(0, 5);
  if (!ids.length) throw new SourceError("No recent public videos");
  const stats = new URLSearchParams({ id: ids.join(","), key, part: "statistics,snippet" });
  const result = await json<{
    items?: { id: string; snippet?: { channelId: string }; statistics?: { viewCount?: string } }[];
  }>(`https://www.googleapis.com/youtube/v3/videos?${stats}`);
  const rows = (result.items ?? []).filter(
    (r) => r.snippet?.channelId === channel && ids.includes(r.id),
  );
  return { sample: rows.length, views: total(rows.map((r) => r.statistics?.viewCount)) };
}
export async function blueskyEngagement(did: string): Promise<Engagement> {
  const params = new URLSearchParams({ actor: did, filter: "posts_no_replies", limit: "20" });
  const data = await json<{
    feed?: {
      reason?: unknown;
      post?: { author?: { did: string }; likeCount?: number; repostCount?: number };
    }[];
  }>(`https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?${params}`);
  const posts = (data.feed ?? [])
    .filter((r) => !r.reason && r.post?.author?.did === did)
    .slice(0, 10);
  return {
    sample: posts.length,
    likes: total(posts.map((r) => r.post?.likeCount)),
    reposts: total(posts.map((r) => r.post?.repostCount)),
  };
}
export async function xEngagement(user: string, token: string): Promise<Engagement> {
  const params = new URLSearchParams({
    exclude: "replies,retweets",
    "tweet.fields": "public_metrics,author_id",
    max_results: "10",
  });
  const data = await json<{
    data?: { author_id?: string; public_metrics?: { impression_count?: number } }[];
  }>(`https://api.x.com/2/users/${encodeURIComponent(user)}/tweets?${params}`, {
    headers: bearer(token),
  });
  const posts = (data.data ?? []).filter((r) => r.author_id === user).slice(0, 10);
  return {
    sample: posts.length,
    impressions: total(posts.map((r) => r.public_metrics?.impression_count)),
  };
}
