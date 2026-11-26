export const AUDIENCE_HOSTS: Record<string, readonly string[]> = {
  youtube: ['youtube.com'], x: ['x.com', 'twitter.com'], instagram: ['instagram.com'],
  facebook: ['facebook.com', 'fb.com'], linkedin: ['linkedin.com'], threads: ['threads.net', 'threads.com'],
  tiktok: ['tiktok.com'], github: ['github.com'], bluesky: ['bsky.app'],
};
/**
 * The platform host without the known mobile/web/country prefixes browsers add
 * (www., m., mobile., web., and two-letter country subdomains for LinkedIn only).
 */
export function audienceHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(/^(?:www|m|mobile|web)\./, '');
  return /^[a-z]{2}\.linkedin\.com$/.test(host) ? host.slice(3) : host;
}
/** The platform whose profile host this URL uses, or null. */
export function detectAudiencePlatform(input: string): string | null {
  try {
    const host = audienceHost(new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`).hostname);
    return Object.keys(AUDIENCE_HOSTS).find(platform => AUDIENCE_HOSTS[platform].includes(host)) ?? null;
  } catch {
    return null;
  }
}
/** Profile tabs that may follow the handle in a pasted URL; they still identify the profile. */
const PROFILE_TABS: Record<string, readonly string[]> = {
  instagram: ['reels', 'tagged', 'guides', 'igtv'],
  x: ['with_replies', 'media', 'likes', 'highlights', 'articles', 'followers', 'following', 'verified_followers'],
  threads: ['replies', 'reposts', 'media'],
  facebook: ['about', 'posts', 'photos', 'videos', 'reels', 'reviews', 'community', 'followers', 'mentions', 'events'],
  tiktok: [], github: [],
};
const LINKEDIN_TABS = ['about', 'posts', 'people', 'jobs', 'life', 'videos', 'events', 'insights', 'recent-activity', 'details'];
/** Channel tabs that may follow /@handle or /channel/UC...; dropped from the saved URL. */
const YOUTUBE_TABS = ['videos', 'featured', 'shorts', 'streams', 'playlists', 'community', 'about', 'podcasts', 'releases', 'posts'];
const YOUTUBE_RESERVED = ['watch', 'shorts', 'playlist', 'results', 'feed', 'embed', 'live', 'post', 'hashtag'];
export function audienceProfile(platform: string, input: string) {
  const u = new URL(input);
  const host = audienceHost(u.hostname);
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !AUDIENCE_HOSTS[platform]?.includes(host)) throw new Error('Use an HTTPS profile URL on the selected platform.');
  const raw = u.pathname.split('/').filter(Boolean);
  const parts = raw.map(decodeURIComponent);
  let handle = '';
  let channelId: string | undefined;
  let legacyUsername = false;
  /** Keep only the first `n` path segments (drops a trailing profile tab). */
  const keep = (n: number) => { if (raw.length > n) u.pathname = '/' + raw.slice(0, n).join('/'); };
  if (platform === 'youtube') {
    const tab = (i: number) => parts.length === i + 1 && YOUTUBE_TABS.includes(parts[i].toLowerCase());
    if (parts[0] === 'channel' && /^UC[\w-]{20,}$/.test(parts[1] || '')) { channelId = parts[1]; if (tab(2)) keep(2); }
    else if (parts[0]?.startsWith('@')) { handle = parts[0].slice(1); if (tab(1)) keep(1); }
    else if (parts[0] === 'user' && parts[1]) { handle = parts[1]; legacyUsername = true; }
    else if (parts[0] === 'c' || (parts.length === 1 && !YOUTUBE_RESERVED.includes(parts[0].toLowerCase())))
      throw new Error('YouTube custom URLs (/c/Name or youtube.com/Name) cannot be looked up by the YouTube Data API. Open the channel and copy its @handle URL.');
    else throw new Error('Use the YouTube /@handle or /channel/UC... URL, not a video link.');
  } else if (platform === 'linkedin') {
    if (!['in', 'company', 'showcase'].includes(parts[0]) || parts.length < 2 || (parts.length > 2 && !LINKEDIN_TABS.includes(parts[2]))) throw new Error('Use the LinkedIn person or company profile URL.');
    handle = parts[1];
    keep(2);
  } else if (platform === 'bluesky') {
    if (parts[0] !== 'profile' || parts.length !== 2) throw new Error('Use a bsky.app/profile/handle profile URL.');
    handle = parts[1];
  } else if (platform === 'facebook' && parts[0] === 'profile.php') {
    handle = u.searchParams.get('id') || '';
  } else if (platform === 'facebook' && parts[0] === 'people' && /^\d+$/.test(parts[2] || '')) {
    // facebook.com/people/Display-Name/<numeric id>/ identifies the Page by its id.
    handle = parts[2];
  } else {
    if (parts.length === 2 && PROFILE_TABS[platform]?.includes(parts[1])) keep(1);
    else if (parts.length !== 1) throw new Error('Use the profile URL, not a post, repository or video URL.');
    handle = parts[0].replace(/^@/, '');
  }
  if ((!handle && !channelId) || /[\s/?#]/.test(handle) || ['home', 'login', 'explore', 'search', 'reel', 'reels', 'stories', 'p', 'watch', 'i'].includes(handle.toLowerCase())) throw new Error('The URL does not identify a public profile.');
  u.hash = '';
  if (platform !== 'facebook') u.search = '';
  return { handle, channelId, legacyUsername, url: u.toString() };
}
/** URL aliases and tracking parameters must not create duplicate measurements. */
export function audienceProfileKey(platform: string, input: string): string {
  const profile = audienceProfile(platform, input);
  return `${platform}:${profile.channelId ? `channel:${profile.channelId}` : profile.legacyUsername ? `user:${profile.handle.toLowerCase()}` : profile.handle.toLowerCase()}`;
}
const PLATFORM_NAMES: Record<string, string> = {
  youtube: 'YouTube', x: 'X', instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn',
  threads: 'Threads', tiktok: 'TikTok', github: 'GitHub', bluesky: 'Bluesky',
};
export type ProfileUrlCheck =
  | { ok: true; url: string; handle: string; profile: ReturnType<typeof audienceProfile> }
  | { ok: false; message: string; description?: string; duplicateOf?: string };
/**
 * One validation for adding and editing a tracked profile: scheme, platform host,
 * profile shape and duplicates (ignoring `excludeId`, the profile being edited).
 */
export function validateProfileUrl(
  platform: string,
  input: string,
  accounts: ReadonlyArray<{ id: string; platform: string; url: string }>,
  excludeId?: string,
): ProfileUrlCheck {
  const clean = input.trim();
  if (!clean) return { ok: false, message: 'Enter the public profile URL' };
  if (/^[a-z][a-z0-9+.-]*:/i.test(clean) && !/^https?:\/\//i.test(clean)) return { ok: false, message: 'Use an HTTP or HTTPS profile URL' };
  const normalised = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
  let parsed: URL;
  try { parsed = new URL(normalised); } catch { return { ok: false, message: 'That does not look like a valid profile URL' }; }
  const host = audienceHost(parsed.hostname);
  if (!AUDIENCE_HOSTS[platform]?.includes(host)) {
    return { ok: false, message: `URL does not look like a ${PLATFORM_NAMES[platform] || platform} profile`, description: `Detected host: ${parsed.hostname.toLowerCase()}` };
  }
  let profile: ReturnType<typeof audienceProfile>;
  try { profile = audienceProfile(platform, normalised); } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Invalid profile URL' };
  }
  const key = audienceProfileKey(platform, normalised);
  const duplicate = accounts.find(account => {
    if (account.id === excludeId) return false;
    try { return audienceProfileKey(account.platform, account.url) === key; } catch { return account.url.toLowerCase() === profile.url.toLowerCase(); }
  });
  if (duplicate) return { ok: false, message: 'This profile is already tracked', duplicateOf: duplicate.id };
  return { ok: true, url: profile.url, handle: profile.handle || profile.channelId || host, profile };
}
export function measuredCount(value: unknown): number | null {
  if (typeof value === 'string' && !/^\d+$/.test(value)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
/** Parse JSON only, never execute page scripts. A nearby unrelated count is not evidence. */
export function profileJsonMetrics(platform: string, handle: string, html: string): { followers: number; posts: number | null } | null {
  const candidates: Array<{ followers: number; posts: number | null }> = [];
  let visited = 0;
  const same = (value: unknown) => typeof value === 'string' && value.replace(/^@/, '').toLowerCase() === handle.toLowerCase();
  const walk = (value: unknown, depth = 0) => {
    if (++visited > 20_000 || depth > 30) return;
    if (Array.isArray(value)) { value.forEach(item => walk(item, depth + 1)); return; }
    const row = object(value); if (!row) return;
    let followers: number | null = null, posts: number | null = null;
    if (platform === 'instagram' && same(row.username)) {
      followers = measuredCount(object(row.edge_followed_by)?.count);
      posts = measuredCount(object(row.edge_owner_to_timeline_media)?.count);
    }
    if (platform === 'x' && same(row.screen_name)) {
      followers = measuredCount(row.followers_count); posts = measuredCount(row.statuses_count);
    }
    if (platform === 'tiktok' && same(object(row.user)?.uniqueId)) {
      const stats = object(row.stats) || object(row.statsV2);
      followers = measuredCount(stats?.followerCount); posts = measuredCount(stats?.videoCount);
    }
    if (followers !== null) candidates.push({ followers, posts });
    Object.values(row).forEach(child => walk(child, depth + 1));
  };
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = match[1].trim();
    if (body.length > 2_000_000 || (body[0] !== '[' && body[0] !== '{')) continue;
    try { walk(JSON.parse(body)); } catch { /* Scripts are not JSON; never eval. */ }
  }
  const counts = new Set(candidates.map(item => item.followers));
  return counts.size === 1 ? candidates[0] : null;
}
