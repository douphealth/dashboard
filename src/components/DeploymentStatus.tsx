import { useEffect, useState } from "react";
import {
  deploymentSummary,
  readBuildInfo,
  type BuildInfo,
  type ServingDeployment,
} from "@/lib/buildInfo";

const TONE = {
  ok: "border-emerald-500/30 bg-emerald-500/5",
  warn: "border-amber-500/30 bg-amber-500/5",
  bad: "border-red-500/30 bg-red-500/5",
  unknown: "border-border bg-secondary/30",
} as const;

/** This app's own Pages project in the device-only Cloudflare snapshot, matched by the page's host. */
async function servingDeployment(): Promise<ServingDeployment | null> {
  const cf = await import("@/lib/cloudflareControlClient");
  await cf.hydrateCloudflareControl();
  const snapshot = cf.peekCloudflareControl();
  const host = window.location.host.toLowerCase();
  const row = snapshot?.inventory?.rows.find(
    (r) =>
      r.kind === "pages" &&
      [r.pagesDevUrl, r.publicUrl, ...r.domains.map((d) => `https://${d}`)].some((url) => {
        try {
          return !!url && new URL(url).host.toLowerCase() === host;
        } catch {
          return false;
        }
      }),
  );
  if (!row || !snapshot) return null;
  return {
    name: row.name,
    commit: row.commit,
    health: row.health,
    latestCommit: row.latestProduction?.commit ?? null,
    checkedAt: snapshot.fetchedAt,
  };
}

/** Deployment line for Settings: the desktop status bar is hidden on phones. */
export default function DeploymentStatus() {
  const [build, setBuild] = useState<BuildInfo | null>(null);
  const [serving, setServing] = useState<ServingDeployment | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    let alive = true;
    void Promise.all([
      readBuildInfo(controller.signal),
      servingDeployment().catch(() => null),
    ]).then(([info, live]) => {
      window.clearTimeout(timeout);
      if (!alive) return;
      setBuild(info);
      setServing(live);
      setReady(true);
    });
    return () => {
      alive = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  if (!ready) return <p className="text-xs text-muted-foreground">Checking deployment…</p>;
  const summary = deploymentSummary(build, serving);
  return (
    <div className={`rounded-xl border p-3 text-sm ${TONE[summary.tone]}`} aria-label="Deployment">
      <div className="text-xs font-semibold text-muted-foreground">Deployment</div>
      {summary.lines.map((line) => (
        <p key={line} className="mt-1 break-words leading-relaxed">
          {line}
        </p>
      ))}
    </div>
  );
}
