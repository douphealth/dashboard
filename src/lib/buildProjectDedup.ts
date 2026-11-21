import type { BuildProject } from "@/lib/db";
import { getGitHubRepoKey } from "@/lib/unifiedGitHubCatalog";

/**
 * The same app can be stored several times (seeded on different devices before
 * sync, or by older app versions with random IDs). These helpers collapse those
 * copies into one row for display without deleting anything.
 */
const normName = (value?: string) =>
  (value || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9\u0370-\u03ff]+/g, " ").trim();

const urlIdentity = (value?: string) => {
  try {
    const parsed = new URL(String(value || "").trim());
    if (!/^https?:$/.test(parsed.protocol)) return "";
    return parsed.hostname.toLowerCase().replace(/^www\./, "") + parsed.pathname.replace(/\/+$/, "").toLowerCase();
  } catch {
    return "";
  }
};

const isEmpty = (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && value.length === 0);

const filled = (project: BuildProject) =>
  Object.values(project).filter((value) => !isEmpty(value)).length;

/** Newest edit first, then the most complete copy, then a stable id order. */
const rank = (a: BuildProject, b: BuildProject) =>
  (b.lastWorkedOn || "").localeCompare(a.lastWorkedOn || "") || filled(b) - filled(a) || a.id.localeCompare(b.id);

export type BuildProjectGroup = { project: BuildProject; duplicateIds: string[] };

export function groupBuildProjects(projects: BuildProject[]): BuildProjectGroup[] {
  const groups = new Map<string, BuildProject[]>();
  const repoGroupsByName = new Map<string, Set<string>>();
  const repoGroupsByUrl = new Map<string, Set<string>>();
  const loose: BuildProject[] = [];
  const add = (index: Map<string, Set<string>>, key: string, group: string) => {
    if (!key) return;
    const set = index.get(key) ?? new Set<string>();
    set.add(group);
    index.set(key, set);
  };

  for (const project of projects) {
    const repo = getGitHubRepoKey(project.githubRepo);
    if (!repo) { loose.push(project); continue; }
    const key = `repo:${repo}`;
    groups.set(key, [...(groups.get(key) ?? []), project]);
    add(repoGroupsByName, normName(project.name), key);
    add(repoGroupsByUrl, urlIdentity(project.deployedUrl), key);
  }

  for (const project of loose) {
    const url = urlIdentity(project.deployedUrl);
    const name = normName(project.name);
    // Attach a repo-less copy to a repo group only when exactly one group matches.
    const byUrl = url ? repoGroupsByUrl.get(url) : undefined;
    const byName = name ? repoGroupsByName.get(name) : undefined;
    const target = byUrl?.size === 1 ? [...byUrl][0] : byName?.size === 1 ? [...byName][0] : undefined;
    const key = target ?? (name ? `name:${name}` : url ? `url:${url}` : `id:${project.id}`);
    groups.set(key, [...(groups.get(key) ?? []), project]);
  }

  return [...groups.values()].map((copies) => {
    const ordered = [...copies].sort(rank);
    const [primary, ...rest] = ordered as [BuildProject, ...BuildProject[]];
    const merged: Record<string, unknown> = { ...primary };
    for (const copy of rest) {
      for (const [field, value] of Object.entries(copy)) {
        if (field === "id" || isEmpty(value)) continue;
        const current = merged[field];
        if (Array.isArray(current) && Array.isArray(value)) merged[field] = [...new Set([...current, ...value])];
        else if (isEmpty(current)) merged[field] = value;
      }
    }
    return { project: merged as unknown as BuildProject, duplicateIds: rest.map((copy) => copy.id) };
  });
}

export function dedupeBuildProjects(projects: BuildProject[]): BuildProject[] {
  return groupBuildProjects(projects).map((group) => group.project);
}
