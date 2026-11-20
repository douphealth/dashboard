import type { RepoOpsRow } from "@/lib/repoOps";
import { healthOf } from "@/lib/cloudflareWorkspace";

/**
 * Plain-language answer to "what is this repository for, and can I delete it?"
 * Built only from observed evidence (Cloudflare build links, saved/homepage
 * links, GitHub flags and push dates). Never a name guess.
 */
export type RepoRole =
  | "serving"
  | "connected"
  | "website"
  | "active"
  | "archived"
  | "dormant"
  | "candidate"
  | "unknown";
export interface RepoPurpose {
  role: RepoRole;
  label: string;
  /** One sentence describing what is connected. */
  detail: string;
  /** Delete guidance shown next to the role. */
  advice: string;
  cleanupCandidate: boolean;
}
const DAY = 86_400_000;
const ago = (ms: number) => {
  const d = Math.floor(ms / DAY);
  if (d < 1) return "today";
  if (d < 60) return d + " days ago";
  const m = Math.round(d / 30);
  return m < 24 ? m + " months ago" : Math.round(d / 365) + " years ago";
};
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function repoPurpose(row: RepoOpsRow, cloudflareComplete: boolean, now = Date.now()): RepoPurpose {
  const pushed = row.pushedAt ? Date.parse(row.pushedAt) : NaN;
  const age = Number.isFinite(pushed) ? now - pushed : NaN;
  const pushedText = Number.isFinite(age) ? "last push " + ago(age) : "push date unknown";
  const live = row.cloudflare.filter((c) => healthOf(c) === "live");
  if (live.length) {
    const names = live.map((c) => c.name + (c.kind === "worker" ? " (Worker)" : " (Pages)"));
    const domains = [...new Set(live.flatMap((c) => c.domains))];
    return {
      role: "serving",
      label: "Live on Cloudflare",
      detail:
        "Builds " + names.join(", ") +
        (domains.length ? " — serving " + domains.slice(0, 3).join(", ") + (domains.length > 3 ? " +" + (domains.length - 3) : "") : "") +
        ".",
      advice: "Keep: deleting it stops future rebuilds of " + (live.length === 1 ? "this site" : "these sites") + ".",
      cleanupCandidate: false,
    };
  }
  if (row.cloudflare.length) {
    const c = row.cloudflare[0];
    return {
      role: "connected",
      label: "On Cloudflare, not live",
      detail: "Connected to " + row.cloudflare.map((x) => x.name).join(", ") + " but " +
        (healthOf(c) === "failing" ? "the latest build failed" : "no successful deployment is serving") + ".",
      advice: "Fix the build, or delete the Cloudflare project first if it is no longer needed.",
      cleanupCandidate: false,
    };
  }
  if (row.appUrl) {
    const where = row.appEvidence?.label ? " (" + row.appEvidence.label + ")" : "";
    return {
      role: "website",
      label: "Website elsewhere",
      detail: "Linked to " + host(row.appUrl) + where + " — not built by your Cloudflare accounts, so it may be hosted on another service.",
      advice: "Open the link first: if the site is still up, the code here likely powers it.",
      cleanupCandidate: false,
    };
  }
  if (!cloudflareComplete)
    return {
      role: "unknown",
      label: "Checking…",
      detail: "Cloudflare data is not complete yet, so connections cannot be confirmed.",
      advice: "Wait for Cloudflare to finish loading before deciding.",
      cleanupCandidate: false,
    };
  if (row.archived)
    return {
      role: "archived",
      label: "Archived",
      detail: "Read-only on GitHub, no deployment or website found; " + pushedText + ".",
      advice: "Safe to delete if you no longer need its history.",
      cleanupCandidate: !(row.stars && row.stars > 5),
    };
  if (Number.isFinite(age) && age <= 30 * DAY)
    return {
      role: "active",
      label: "Active code",
      detail: "Worked on recently (" + pushedText + ") but nothing deploys it and no website is linked.",
      advice: "Keep: probably work in progress, a library or a tool.",
      cleanupCandidate: false,
    };
  const untouched = Number.isFinite(age) && age > (row.fork ? 180 : 365) * DAY;
  const engaged = (row.stars || 0) > 5 || (row.openIssues || 0) > 0;
  if (untouched && !engaged)
    return {
      role: "candidate",
      label: "Cleanup candidate",
      detail: (row.fork ? "Fork with " : "") + "no deployment, no website and " + pushedText + ".",
      advice: "Likely safe to delete or archive — check the description first.",
      cleanupCandidate: true,
    };
  return {
    role: "dormant",
    label: "Not deployed",
    detail: "No Cloudflare project builds it and no website is linked; " + pushedText + ".",
    advice: engaged ? "Has stars or open issues — review before deleting." : "Review: archive it if you are not using it.",
    cleanupCandidate: false,
  };
}
