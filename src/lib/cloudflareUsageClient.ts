import { useEffect, useState } from "react";
import { getCloudflareUsage } from "@/lib/cloudflareControl.functions";
import type { CloudflareUsageReport } from "@/lib/cloudflareUsage";
import { onPrivateSnapshotsCleared } from "@/lib/snapshotCache";

const TTL = 15 * 60_000;
let cache: { at: number; value: CloudflareUsageReport } | null = null;
let inflight: Promise<CloudflareUsageReport> | null = null;
const listeners = new Set<(v: CloudflareUsageReport | null) => void>();
onPrivateSnapshotsCleared(() => {
  cache = null;
  listeners.forEach((l) => l(null));
});

export function loadCloudflareUsage(force = false): Promise<CloudflareUsageReport> {
  if (!force && cache && Date.now() - cache.at < TTL) return Promise.resolve(cache.value);
  if (inflight) return inflight;
  inflight = getCloudflareUsage({ data: { force } })
    .then((value) => {
      cache = { at: Date.now(), value };
      listeners.forEach((l) => l(value));
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Shared, deduplicated usage report (null until loaded or when locked). */
export function useCloudflareUsage(enabled = true) {
  const [report, setReport] = useState<CloudflareUsageReport | null>(cache?.value ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    listeners.add(setReport);
    return () => {
      listeners.delete(setReport);
    };
  }, []);
  const refresh = (force = false) => {
    setLoading(true);
    setError(null);
    loadCloudflareUsage(force)
      .then(setReport)
      .catch(() => setError("Usage could not be loaded. Unlock with your owner passcode and try again."))
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    if (enabled) refresh(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return { report, loading, error, refresh };
}
