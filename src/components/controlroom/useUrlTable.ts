import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getIndexEngineSite } from "@/lib/controlRoom.functions";
import type { UrlTable } from "@/lib/controlRoom/types";

/** One Index Engine site table, loaded on demand and shared by URL intelligence and Architecture. */
export function useUrlTable() {
  const load = useServerFn(getIndexEngineSite);
  const [table, setTable] = useState<UrlTable | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fetchSite = async (site: string) => {
    setBusy(true);
    setError(null);
    try {
      setTable(await load({ data: { site } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { table, busy, error, fetchSite };
}
