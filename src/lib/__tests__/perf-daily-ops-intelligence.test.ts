// @vitest-environment jsdom
// PERF-3: Today's "For you today" feed must not be recomputed for every table
// that resolves at startup, nor when only a task changes (the selector never
// reads tasks).
import "fake-indexeddb/auto";
import { createElement } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ intelligence: 0 }));
vi.mock("@/lib/intelligence", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/intelligence")>();
  return {
    ...actual,
    selectIntelligence: (input: Parameters<typeof actual.selectIntelligence>[0]) => {
      calls.intelligence++;
      return actual.selectIntelligence(input);
    },
  };
});
vi.mock("@/hooks/useGoogleCalendar", () => ({
  useGoogleCalendar: () => ({ rawEvents: [], connected: false }),
}));
vi.mock("@/lib/googleCalendar", () => ({ isGCalConnected: () => false }));

import { db } from "@/lib/db";
import { useDailyOps } from "@/hooks/useDailyOps";

afterEach(() => cleanup());

const now = new Date().toISOString();

describe("Today intelligence feed recomputation (PERF-3)", () => {
  it("computes the feed at most twice at startup and not at all after a task-only edit", async () => {
    await db.websites.bulkPut([
      {
        id: "w1",
        name: "GearUpToFit",
        url: "https://gearuptofit.com",
        niche: "running shoes",
        status: "active",
      },
    ] as any);
    await db.streamItems.bulkPut(
      Array.from({ length: 40 }, (_, i) => ({
        id: `s${i}`,
        kind: "trend",
        status: "active",
        title: i % 2 ? `Best running shoes of the year ${i}` : `Unrelated story ${i}`,
        url: `https://news.example.com/${i}`,
        source: "Example",
        discoveredAt: now,
        publishedAt: now,
      })) as any,
    );
    await db.tasks.bulkPut([
      {
        id: "t1",
        title: "Write review",
        status: "todo",
        priority: "high",
        category: "work",
        createdAt: now,
        subtasks: [],
      },
    ] as any);

    const seen: { tasks: number; intel: number }[] = [];
    function Probe() {
      const ops = useDailyOps();
      seen.push({ tasks: ops.allTasks.length, intel: ops.intelligence.length });
      return null;
    }
    calls.intelligence = 0;
    render(createElement(Probe));
    await waitFor(() => expect(seen.at(-1)?.tasks).toBe(1));
    await waitFor(() => expect(seen.at(-1)?.intel).toBeGreaterThan(0));
    const startup = calls.intelligence;
    expect(startup).toBeGreaterThan(0);
    expect(startup).toBeLessThanOrEqual(2);

    await act(async () => {
      await db.tasks.put({
        id: "t2",
        title: "Second task",
        status: "todo",
        priority: "low",
        category: "work",
        createdAt: now,
        subtasks: [],
      } as any);
    });
    await waitFor(() => expect(seen.at(-1)?.tasks).toBe(2));
    expect(calls.intelligence).toBe(startup);
  });
});
