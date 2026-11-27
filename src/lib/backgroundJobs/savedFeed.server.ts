/**
 * The email Worker's feed reader: the source's saved (already verified) feed URL only, never a
 * discovery crawl. One request plus at most three redirect hops, so a feed costs at most the
 * four subrequests the jobs budget for it, even when the publisher refuses. Finding a feed that
 * moved stays with the app's own collection (readSourceFeed), which saves the new URL.
 */
import { assertFeedDocument } from "@/lib/publicFeedFetch.server";
import { httpGet, knownPublisherFeed, parseFeed, type RawItem } from "@/lib/controlCenter.server";

export async function readSavedFeed(pageUrl: string, savedFeedUrl?: string): Promise<{ feedUrl: string; items: RawItem[] }> {
  // The same official links the app uses for a few publishers; picking one costs no request.
  const feedUrl = knownPublisherFeed(pageUrl) || savedFeedUrl;
  if (!feedUrl) throw new Error("No saved feed URL. Mission Control finds the feed while it is open.");
  const xml = await httpGet(feedUrl);
  assertFeedDocument(xml);
  return { feedUrl, items: parseFeed(xml, feedUrl) };
}
