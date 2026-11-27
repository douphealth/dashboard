export interface BuildInfo {
  commit: string;
  builtAt: string;
}

/** Accept only the manifest generated for this application, never a guessed version. */
export function parseBuildInfo(value: unknown): BuildInfo | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.app !== "mission-control" ||
    typeof record.commit !== "string" ||
    !/^[a-f\d]{40}$/i.test(record.commit)
  )
    return null;
  if (
    typeof record.builtAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T/.test(record.builtAt) ||
    !Number.isFinite(Date.parse(record.builtAt))
  )
    return null;
  return { commit: record.commit.toLowerCase(), builtAt: record.builtAt };
}

export async function readBuildInfo(
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<BuildInfo | null> {
  try {
    const response = await fetcher("/build-info.json", {
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (!response.ok) return null;
    return parseBuildInfo(await response.json());
  } catch {
    // Missing local-development manifests, offline requests and an expired Access
    // session cannot substantiate a deployment version and must not break the app.
    return null;
  }
}

/** The live site's own Cloudflare Pages project, as the inventory reports it. */
export interface ServingDeployment {
  name: string;
  commit: string | null;
  health?: "live" | "failing" | "building" | "none" | "unknown";
  latestCommit?: string | null;
  checkedAt: string;
}

export interface DeploymentSummary {
  tone: "ok" | "warn" | "bad" | "unknown";
  lines: string[];
}

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "unknown");

/** Same commit when one SHA is a prefix of the other (at least 7 characters). */
export function sameCommit(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  const n = Math.min(x.length, y.length);
  return n >= 7 && x.slice(0, n) === y.slice(0, n);
}

/**
 * Plain-language deployment state for Settings (shown on phones too): the
 * version this tab runs, and when the Cloudflare inventory was read on this
 * device, what the live site serves and whether its newest build failed.
 */
export function deploymentSummary(
  build: BuildInfo | null,
  serving: ServingDeployment | null,
): DeploymentSummary {
  const lines: string[] = [];
  if (build)
    lines.push(
      `This app: version ${short(build.commit)}, built ${build.builtAt.slice(0, 16).replace("T", " ")} UTC.`,
    );
  else lines.push("This app's version is unavailable here (local or preview build).");
  if (!serving) {
    lines.push(
      "Live deployment status appears after the Cloudflare inventory is read on this device.",
    );
    return { tone: build ? "ok" : "unknown", lines };
  }
  const checked = `Cloudflare checked ${serving.checkedAt.slice(0, 16).replace("T", " ")} UTC`;
  if (serving.health === "failing") {
    const newest = serving.latestCommit ? ` (version ${short(serving.latestCommit)})` : "";
    lines.push(
      `The newest build of ${serving.name}${newest} failed; the live site still serves ${short(serving.commit)} (${checked}).`,
    );
    return { tone: "bad", lines };
  }
  if (serving.health === "building") {
    lines.push(
      `A new build of ${serving.name} is in progress; the live site serves ${short(serving.commit)} (${checked}).`,
    );
    return { tone: "warn", lines };
  }
  if (build && serving.commit && !sameCommit(build.commit, serving.commit)) {
    lines.push(
      `The live site serves ${short(serving.commit)}; this tab runs ${short(build.commit)}. Reload to get the live version (${checked}).`,
    );
    return { tone: "warn", lines };
  }
  lines.push(`The live site serves ${short(serving.commit)} (${checked}).`);
  return { tone: "ok", lines };
}
