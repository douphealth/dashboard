import { useLiveQuery } from "dexie-react-hooks";
import { db, type StreamItem } from "@/lib/db";

const EMPTY: StreamItem[] = [];

/**
 * Trends stories only, through the [kind+status] index, so mention writes do
 * not re-run the Trends pipeline.
 */
export const useIndustryStreamItems = () =>
  useLiveQuery(
    () =>
      db.streamItems
        .where("[kind+status]")
        .anyOf([
          ["industry", "active"],
          ["industry", "archived"],
        ])
        .toArray(),
    [],
  ) ?? EMPTY;
