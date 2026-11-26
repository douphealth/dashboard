import { canonicalWebUrl } from "./intelligenceQuality";

/**
 * Starter sources once shipped single generic words ("Pages", "Actions",
 * "Workers", "security") as topics, which boosted unrelated headlines. Rows
 * still holding exactly the old seed topics are upgraded in place; a source
 * whose topics the owner edited is never touched. Ids and URLs never change.
 */
export const STARTER_TOPIC_UPGRADES: ReadonlyArray<{
  url: string;
  from: readonly string[];
  to: readonly string[];
}> = [
  {
    url: "https://github.blog/changelog/",
    from: ["GitHub", "Actions", "security", "Copilot"],
    to: ["GitHub", "GitHub Actions", "GitHub security", "Copilot"],
  },
  {
    url: "https://blog.cloudflare.com/",
    from: ["Cloudflare", "Workers", "Pages", "security"],
    to: ["Cloudflare", "Cloudflare Workers", "Cloudflare Pages", "Cloudflare security"],
  },
];

const sameTopics = (a: readonly string[] | undefined, b: readonly string[]) =>
  Array.isArray(a) && a.length === b.length && a.every((topic, index) => topic === b[index]);

/** Every member row of a starter source moves together so grouping stays intact. */
export function planStarterTopicUpgrade(
  rows: ReadonlyArray<{ id: string; url: string; topics?: string[] }>,
): Array<{ id: string; topics: string[] }> {
  const plan: Array<{ id: string; topics: string[] }> = [];
  for (const upgrade of STARTER_TOPIC_UPGRADES) {
    const key = canonicalWebUrl(upgrade.url);
    for (const row of rows) {
      if (canonicalWebUrl(row.url) === key && sameTopics(row.topics, upgrade.from))
        plan.push({ id: row.id, topics: [...upgrade.to] });
    }
  }
  return plan;
}
