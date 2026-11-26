import { useLiveQuery } from "dexie-react-hooks";
import { db, type StreamItem } from "@/lib/db";

const EMPTY: StreamItem[] = [];

/**
 * Trends stories only, through the kind index, so mention writes do not re-run
 * the Trends pipeline. A row synced or restored without a status is treated as
 * active, as the morning email treats it, instead of disappearing from Trends.
 */
export const useIndustryStreamItems = () =>
  useLiveQuery(
    async () =>
      (await db.streamItems.where("kind").equals("industry").toArray()).map((item) =>
        item.status ? item : { ...item, status: "active" as const },
      ),
    [],
  ) ?? EMPTY;
