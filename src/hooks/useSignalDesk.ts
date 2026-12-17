import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { getSignalSummary, refreshQuerySignals } from "@/lib/collectedResults.functions";
import { onPrivateSnapshotsCleared } from "@/lib/snapshotCache";
import type { Website } from "@/lib/db";
import { bareHost } from "@/lib/intelligenceRunQuality";
import { newDesk } from "@/lib/signals/model";
import type { Summary } from "@/lib/signals/summary";

type Snapshot = Summary & { loading?: boolean };

export function useSignalDesk(sites?: Website[]) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ checks: [], loading: true });
  const [refreshing, setRefreshing] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    const token = ++generation.current;
    const invalidate = () => {
      generation.current++;
    };
    const clear = onPrivateSnapshotsCleared(() => {
      invalidate();
      setSnapshot({ warning: "Unlock to load private signals.", checks: [] });
      setRefreshing(false);
    });
    let pending = false,
      nextReadAt = 0;
    async function read() {
      if (pending || token !== generation.current || document.hidden || Date.now() < nextReadAt)
        return;
      pending = true;
      nextReadAt = Date.now() + 60_000;
      try {
        const result = await getSignalSummary();
        if (token === generation.current) setSnapshot(result);
      } catch {
        if (token === generation.current)
          setSnapshot({
            warning: "Scheduled signals unavailable. Check owner access and the Worker connection.",
            checks: [],
          });
      } finally {
        pending = false;
      }
    }
    const visible = () => {
      if (!document.hidden && !pending && token === generation.current) void read();
    };
    document.addEventListener("visibilitychange", visible);
    void read();
    const timer = setInterval(read, 30 * 60_000);
    return () => {
      invalidate();
      clear();
      document.removeEventListener("visibilitychange", visible);
      clearInterval(timer);
    };
  }, []);
  const active = useMemo(
    () => sites?.filter((site) => site.status === "active" && /^https?:\/\//i.test(site.url)) ?? [],
    [sites],
  );
  const desk = useMemo(() => {
    const data = snapshot.desk;
    if (!data || !sites) return data;
    const current = new Map(active.map((site) => [site.id, bareHost(site.url)]));
    return {
      ...data,
      queries: Object.fromEntries(
        Object.entries(data.queries).map(([id, rows]) => [
          id,
          rows.filter((row) => row.siteId === id && current.get(id) === row.host),
        ]),
      ),
      demand: Object.fromEntries(Object.entries(data.demand).filter(([id]) => current.has(id))),
    };
  }, [snapshot.desk, sites, active]);
  async function refresh() {
    if (!active.length || refreshing || snapshot.loading) return;
    const token = generation.current;
    setRefreshing(true);
    let ok = 0;
    try {
      for (let i = 0; i < active.length; i += 4) {
        const results = await refreshQuerySignals({
          data: active.slice(i, i + 4).map(({ id, url }) => ({ id, url })),
        });
        if (token !== generation.current) return;
        ok += results.filter((row) => row.results).length;
        setSnapshot((old) => {
          const before = old.desk ?? newDesk(new Date().toISOString());
          const queries = { ...before.queries };
          const checks = old.checks.filter(
            (row) =>
              !results.some(
                ({ check }) => row.provider === check.provider && row.subject === check.subject,
              ),
          );
          for (const row of results) {
            if (row.results) queries[row.id] = row.results;
            const prior = old.checks.find(
              (c) => c.subject === row.check.subject && c.provider === row.check.provider,
            );
            checks.push(
              row.results
                ? row.check
                : { ...row.check, success: prior?.success, count: prior?.count },
            );
          }
          return { ...old, desk: { ...before, queries }, checks };
        });
        if (results.some((row) => "retryAt" in row.check && row.check.retryAt)) break;
      }
      toast[ok === active.length ? "success" : "warning"](
        `Search Console · ${ok}/${active.length} sites checked`,
        { description: "See source status for coverage." },
      );
    } catch {
      if (token === generation.current)
        toast.error("Could not check Search Console. Verify owner access.");
    } finally {
      if (token === generation.current) setRefreshing(false);
    }
  }
  return { ...snapshot, desk, active, refresh, refreshing };
}
export type Signals = ReturnType<typeof useSignalDesk>;
