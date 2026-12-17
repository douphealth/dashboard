import { parse, type DefaultTreeAdapterMap } from "parse5";
import type { CollectConfig, CollectedMentionItem } from "../backgroundJobs/results";
import { containsExactPhrase, isGoogleNewsUrl, matchIdentity } from "../intelligenceQuality";
import { bareHost } from "../intelligenceRunQuality";
import { publicFeedUrl } from "../publicFeedFetch.server";
import type { ArticleProof } from "./model";
import { boundedText, json, problem, request, SourceError } from "./http.server";

export type Watch = CollectConfig["watches"][number];
const absent = (checkedAt: string, reason: string): ArticleProof => ({
  checkedAt,
  reason,
  outcome: "unavailable",
  linked: null,
  tone: "unknown",
});
function classify(sentence: string): ArticleProof["tone"] {
  if (/[?？]/.test(sentence)) return "question";
  const bad =
    /\b(avoid|broken|unreliable|scam|worse|worst|poor|misleading|unsafe|not (?:good|helpful|recommended)|terrible|failed|disappointing|wrong)\b/i.test(
      sentence,
    );
  const good =
    /\b(great|excellent|love|helpful|recommended|recommend|fantastic|useful|reliable|best)\b/i.test(
      sentence,
    );
  if (bad) return "negative";
  return good ? "positive" : "neutral";
}
function hostMatches(host: string, target: string) {
  return !!target && (host === target || host.endsWith("." + target));
}
export function checkBody(
  watch: Watch,
  text: string,
  links: string[] | null,
  at: string,
  origin: ArticleProof["origin"] = "publisher",
): ArticleProof {
  const target = watch.type === "domain" ? bareHost(watch.term) : bareHost(watch.target);
  const linked = target && links ? links.some((h) => hostMatches(h, target)) : null;
  const normalized = text.replace(/[ \t]+/g, " ").trim();
  if (watch.negatives.some((v) => v.trim() && containsExactPhrase(normalized, v)))
    return {
      checkedAt: at,
      outcome: "not-found",
      linked: null,
      tone: "unknown",
      reason: "Excluded context",
      origin,
    };
  // Separate sentences but not the dots inside a host. Never count the publisher URL as a match.
  for (const fragment of normalized.split(/(?<=[.!?。])\s+|\n+/u)) {
    const sentence = fragment.trim();
    if (sentence.length < 3 || sentence.length > 750) continue;
    const match = matchIdentity({ ...watch, text: sentence });
    if (match && match.confidence !== "low")
      return {
        checkedAt: at,
        outcome: "body",
        sentence,
        linked,
        tone: classify(sentence),
        target: target || undefined,
        origin,
      };
  }
  return {
    checkedAt: at,
    outcome: linked ? "link-only" : "not-found",
    linked,
    tone: "unknown",
    target: target || undefined,
    origin,
    reason: linked
      ? "Direct link found, but no matching sentence"
      : "No matching sentence in the readable body",
  };
}

type Node = DefaultTreeAdapterMap["node"];
const excluded = new Set([
  "head",
  "script",
  "style",
  "form",
  "nav",
  "footer",
  "aside",
  "header",
  "noscript",
  "template",
  "svg",
  "iframe",
  "dialog",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "button",
  "title",
  "textarea",
]);
const breaks = new Set([
  "p",
  "li",
  "br",
  "blockquote",
  "section",
  "div",
  "article",
  "main",
  "tr",
  "figure",
  "figcaption",
]);
/** Parse inert markup, never execute a publisher's scripts or load any subresources. */
export function articleText(html: string, url: string) {
  const document = parse(html);
  let region: "article" | "main" | "body" = "body";
  const links = { article: new Set<string>(), main: new Set<string>(), body: new Set<string>() };
  const containers: { article: string[]; main: string[]; body: string[] } = {
    article: [],
    main: [],
    body: [],
  };
  const stack: { node: Node; inArticle: boolean; inMain: boolean; inText: boolean }[] = [
    { node: document, inArticle: false, inMain: false, inText: false },
  ];
  let visited = 0,
    ambiguous = false;
  while (stack.length) {
    if (++visited > 40_000) throw new SourceError("Document too complex");
    const { node, inArticle, inMain, inText } = stack.pop()!;
    const tag = "tagName" in node ? node.tagName : "";
    const attr = (name: string) =>
      "attrs" in node ? node.attrs.find((a) => a.name === name)?.value : undefined;
    if (
      excluded.has(tag) ||
      attr("hidden") !== undefined ||
      attr("aria-hidden") === "true" ||
      /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attr("style") ?? "")
    )
      continue;
    const article = inArticle || tag === "article",
      main = inMain || tag === "main",
      prose = inText || ["p", "li", "blockquote", "figcaption", "td"].includes(tag);
    if (article) region = "article";
    else if (main && region === "body") region = "main";
    if (tag === "a" && attr("href") !== undefined) {
      try {
        const dest = new URL(attr("href")!, url);
        if (/^https?:$/.test(dest.protocol)) {
          const host = bareHost(dest.href);
          if (article) links.article.add(host);
          if (main) links.main.add(host);
          if (prose) links.body.add(host);
        }
      } catch {
        ambiguous = true;
      }
    }
    const value = "value" in node ? node.value.replace(/\s+/g, " ") : breaks.has(tag) ? "\n" : "";
    if (value) {
      if (article) containers.article.push(value);
      if (main) containers.main.push(value);
      if (prose || breaks.has(tag)) containers.body.push(value);
    }
    if ("childNodes" in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        stack.push({ node: node.childNodes[i], inArticle: article, inMain: main, inText: prose });
  }
  const text = containers[region].join("").trim();
  if (
    !text ||
    /just a moment|verify you are human|enable javascript to continue|access denied/i.test(
      text.slice(0, 350),
    )
  )
    throw new SourceError("No readable publisher body");
  // Do not infer the absence of a link from an incomplete document.
  const complete = /<\/(?:body|html)\s*>/i.test(html) && !ambiguous && !/<base\s/i.test(html);
  return { text, links: complete ? [...links[region]] : null };
}
export function articleUrl(raw: string) {
  const u = publicFeedUrl(raw);
  if (
    !raw ||
    raw.length > 2000 ||
    u.protocol !== "https:" ||
    u.port ||
    isGoogleNewsUrl(raw) ||
    !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/i.test(u.hostname) ||
    /(?:^|\.)(?:test|example|home|lan|arpa|corp|localdomain|local|internal|onion|nip\.io|sslip\.io|localtest\.me|localhost\.direct)$/i.test(
      u.hostname,
    )
  )
    throw new SourceError("Direct public HTTPS publisher URL required");
  u.hash = "";
  return u.href;
}

function publicAddress(type: number, address: string) {
  if (type === 28)
    return (
      /^[23][\da-f]{3}:/i.test(address) &&
      !/^(?:2001:(?:0*:|db8:|0?2:|1[0-9a-f]:)|2002:|3fff:)/i.test(address)
    );
  const values = address.split(".").map(Number),
    [a, b] = values;
  return (
    type === 1 &&
    values.length === 4 &&
    values.every((v) => Number.isInteger(v) && v >= 0 && v <= 255) &&
    a !== 0 &&
    a !== 10 &&
    a !== 127 &&
    a < 224 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && [0, 2, 88, 168].includes(b)) &&
    !(a === 198 && [18, 19, 51].includes(b)) &&
    !(a === 203 && b === 0)
  );
}
/** Only the scheduled Worker invokes this on search results, not an arbitrary-URL RPC.
 * Require both DNS families to be public, then a single non-redirecting fetch on Workers' public egress.
 * Do not enable private-network bindings on this Worker. */
export async function fetchArticle(raw: string) {
  const url = articleUrl(raw),
    host = new URL(url).hostname;
  const replies = await Promise.all(
    ["A", "AAAA"].map((type) =>
      json<{ Status: number; Answer?: { type: number; data: string }[] }>(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,
        { headers: { Accept: "application/dns-json" } },
      ),
    ),
  );
  const addresses = replies
    .flatMap((r) => r.Answer ?? [])
    .filter((a) => a.type === 1 || a.type === 28);
  if (
    replies.some((r) => r.Status !== 0) ||
    !addresses.length ||
    addresses.some((a) => !publicAddress(a.type, a.data))
  )
    throw new SourceError("No verified public publisher address");
  const res = await request(url, {
    headers: { Accept: "text/html", "User-Agent": "MissionControl/4.0 mention-verification" },
  });
  if (!/^text\/html(?:;|$)/i.test(res.headers.get("content-type") ?? "")) {
    await res.body?.cancel();
    throw new SourceError("No HTML article returned");
  }
  return articleText(await boundedText(res, 750_000), url);
}
export function setProof(item: CollectedMentionItem, watch: Watch, proof: ArticleProof) {
  const match =
    proof.outcome === "body" && proof.sentence
      ? matchIdentity({ ...watch, text: proof.sentence })
      : null;
  item.articleProof = proof;
  item.verification = match?.verification ?? "search-only";
  item.confidence = match?.confidence ?? "low";
  item.matchedAnchors = match?.matchedAnchors ?? [];
  item.verificationReason = match
    ? `${proof.origin === "post" ? "Post" : "Publisher body"} matched · ${match.reason}`
    : (proof.reason ?? "Body unverified");
}
export async function proveGroup(rows: { item: CollectedMentionItem; watch: Watch }[], at: string) {
  try {
    const { text, links } = await fetchArticle(rows[0].item.url);
    for (const { item, watch } of rows) setProof(item, watch, checkBody(watch, text, links, at));
  } catch (e) {
    const proof = absent(at, problem(e));
    for (const { item, watch } of rows) setProof(item, watch, proof);
    throw e;
  }
}
