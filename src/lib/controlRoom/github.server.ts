/**
 * Launchpad GitHub adapter: discovers every repository of the douphealth account and reads the
 * latest default-branch workflow run of the repositories that have workflows (about 30, not a sweep).
 * Reuses the managed-account token resolver; private data is never fetched without a token.
 */
import { githubTokenFor } from "@/lib/githubPrivateInventory.server";
import { REGISTRY, REGISTRY_OWNER } from "./registry.data";
import type { AdapterStatus, LaunchpadStatus, RepoLiveState, RegistryRepo } from "./types";

const API = "https://api.github.com";
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const MAX_PAGES = 10;
const CONCURRENCY = 6;
const TTL_MS = 10 * 60_000;
const SETTINGS = ["GITHUB_PORTFOLIO_TOKENS_JSON", "GITHUB_TOKEN"];

let cache: { at: number; value: LaunchpadStatus } | null = null;

type Fetcher = typeof fetch;
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {};
const text = (x: unknown, max = 400) =>
  typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null;

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export async function collectLaunchpadStatus(
  env: Record<string, string | undefined>,
  opts: {
    force?: boolean;
    fetcher?: Fetcher;
    registry?: readonly RegistryRepo[];
    now?: number;
  } = {},
): Promise<LaunchpadStatus> {
  const now = opts.now ?? Date.now();
  if (!opts.force && cache && now - cache.at < TTL_MS && !opts.fetcher) return cache.value;
  const registry = opts.registry ?? REGISTRY;
  const fetcher = opts.fetcher ?? fetch;
  const fetchedAt = new Date(now).toISOString();
  const adapter: AdapterStatus = {
    id: "github",
    label: "GitHub (repositories + Actions)",
    state: "live",
    fetchedAt,
    errors: [],
    remediation: null,
    settings: SETTINGS,
  };
  const result: LaunchpadStatus = { adapter, repos: {}, unclassified: [], missingFromGitHub: [] };
  const token = githubTokenFor(REGISTRY_OWNER, env)?.token;
  if (!token) {
    adapter.state = "not_connected";
    adapter.errors.push("No GitHub token for the douphealth account on this deployment.");
    adapter.remediation =
      'Set GITHUB_PORTFOLIO_TOKENS_JSON = {"douphealth": "<fine-grained token>"} on the Pages project with Metadata: read and Actions: read on all douphealth repositories.';
    return result;
  }
  const get = async (path: string) => {
    const res = await fetcher(API + path, {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error("GitHub HTTP " + res.status);
    return (await res.json()) as unknown;
  };

  // 1. Discovery: every repository the account owns, public and private.
  let complete = false;
  try {
    const me = obj(await get("/user"));
    if (String(me.login || "").toLowerCase() !== REGISTRY_OWNER)
      throw new Error("token belongs to another account");
    for (let page = 1; page <= MAX_PAGES; page++) {
      const rows = await get(
        `/user/repos?affiliation=owner&per_page=100&page=${page}&sort=full_name`,
      );
      if (!Array.isArray(rows)) throw new Error("invalid repository list");
      for (const raw of rows) {
        const r = obj(raw);
        const name = String(r.name || "");
        if (!NAME.test(name) || String(obj(r.owner).login || "").toLowerCase() !== REGISTRY_OWNER)
          continue;
        result.repos[name] = {
          repo: name,
          visibility: r.private === true ? "private" : "public",
          archived: r.archived === true,
          fork: r.fork === true,
          pushedAt: text(r.pushed_at, 40),
          defaultBranch: text(r.default_branch, 200),
          description: text(r.description),
          homepage: text(r.homepage, 300),
          runState: "not_checked",
          latestRun: null,
        };
      }
      if (rows.length < 100) {
        complete = true;
        break;
      }
    }
    if (!complete) throw new Error(`more than ${MAX_PAGES * 100} repositories; list truncated`);
  } catch (error) {
    adapter.state = Object.keys(result.repos).length ? "partial" : "error";
    adapter.errors.push(
      "Repository discovery failed: " + (error instanceof Error ? error.message : "unknown error"),
    );
    adapter.remediation =
      "Check that the douphealth token is valid and has Metadata: read on all repositories.";
  }
  const known = new Set(registry.map((r) => r.repo));
  if (complete) {
    result.unclassified = Object.keys(result.repos)
      .filter((n) => !known.has(n))
      .sort();
    result.missingFromGitHub = registry.map((r) => r.repo).filter((n) => !result.repos[n]);
  }

  // 2. Latest default-branch run for repositories that have workflows (registry or homepage-less discovery).
  const targets = registry.filter(
    (r) => r.workflows.length > 0 && result.repos[r.repo] && !result.repos[r.repo].archived,
  );
  let denied = 0;
  await mapLimit(targets, CONCURRENCY, async (entry) => {
    const live = result.repos[entry.repo];
    const branch = live.defaultBranch ? "&branch=" + encodeURIComponent(live.defaultBranch) : "";
    try {
      const payload = obj(
        await get(
          `/repos/${REGISTRY_OWNER}/${encodeURIComponent(entry.repo)}/actions/runs?per_page=1${branch}`,
        ),
      );
      const run = obj(Array.isArray(payload.workflow_runs) ? payload.workflow_runs[0] : null);
      const url = text(run.html_url, 400);
      if (!url || !url.startsWith("https://github.com/")) {
        live.runState = "no_runs";
        return;
      }
      live.runState = "ok";
      live.latestRun = {
        name: text(run.name, 120) ?? "Workflow",
        status: text(run.status, 30) ?? "unknown",
        conclusion: text(run.conclusion, 30),
        url,
        createdAt: text(run.created_at, 40),
        branch: text(run.head_branch, 200),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      if (/HTTP 40[34]/.test(message)) denied++;
      live.runState = "unavailable";
      live.runError = "Actions read failed: " + message;
    }
  });
  if (denied) {
    if (adapter.state === "live") adapter.state = "partial";
    adapter.errors.push(
      `${denied} repositories refused the Actions read (token lacks Actions: read).`,
    );
    adapter.remediation =
      adapter.remediation ??
      "Add the Actions: read permission to the douphealth fine-grained token, then refresh.";
  }
  cache = { at: now, value: result };
  return result;
}

/** Test hook: forget the isolate cache. */
export function resetLaunchpadCache() {
  cache = null;
}
