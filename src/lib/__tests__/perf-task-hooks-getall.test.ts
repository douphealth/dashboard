// @vitest-environment jsdom
// PERF-4: the task and note hooks must read with one plain getAll, which Dexie's
// liveQuery cache shares between the Sidebar, TopBar, sync bar and Today, instead
// of each component walking the whole table with its own cursor.
import "fake-indexeddb/auto";
import { createElement } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { useAIPrompts, useNotes, useTasks, useTrashedTasks } from "@/hooks/useTableData";

const counts = { getAll: 0, openCursor: 0 };
const store: any = (globalThis as any).IDBObjectStore.prototype;
const index: any = (globalThis as any).IDBIndex.prototype;
for (const proto of [store, index]) {
  const getAll = proto.getAll;
  const openCursor = proto.openCursor;
  proto.getAll = function (...args: unknown[]) {
    counts.getAll++;
    return getAll.apply(this, args);
  };
  proto.openCursor = function (...args: unknown[]) {
    counts.openCursor++;
    return openCursor.apply(this, args);
  };
}

afterEach(() => cleanup());

const now = new Date().toISOString();

describe("table hooks read with getAll, not cursors (PERF-4)", () => {
  it("three task consumers share one getAll and never open a cursor", async () => {
    await db.tasks.bulkPut(
      Array.from({ length: 300 }, (_, i) => ({
        id: `t${i}`,
        title: `Task ${i}`,
        status: i % 3 ? "done" : "todo",
        priority: "low",
        category: "work",
        createdAt: now,
        subtasks: [],
        ...(i % 50 === 0 ? { deletedAt: now } : {}),
      })) as any,
    );
    const seen: number[] = [];
    let trashed = -1;
    function Consumer() {
      const tasks = useTasks();
      seen.push(tasks.length);
      return null;
    }
    function Trash() {
      trashed = useTrashedTasks().length;
      return null;
    }
    counts.getAll = 0;
    counts.openCursor = 0;
    render(
      createElement(
        "div",
        null,
        createElement(Consumer),
        createElement(Consumer),
        createElement(Consumer),
        createElement(Trash),
      ),
    );
    await waitFor(() => expect(seen.filter((n) => n === 294).length).toBeGreaterThanOrEqual(3));
    await waitFor(() => expect(trashed).toBe(6));
    expect(counts.openCursor).toBe(0);
    expect(counts.getAll).toBeLessThanOrEqual(2);
  });

  it("notes and AI prompts keep their kind split without a cursor scan", async () => {
    await db.notes.bulkPut([
      { id: "n1", title: "Plain", content: "", createdAt: now, updatedAt: now },
      { id: "n2", title: "Prompt", content: "", kind: "ai-prompt", createdAt: now, updatedAt: now },
      {
        id: "n3",
        title: "Family",
        content: "",
        kind: "family-schedule",
        createdAt: now,
        updatedAt: now,
      },
    ] as any);
    let notes: string[] = [];
    let prompts: string[] = [];
    function Notes() {
      notes = useNotes().map((n) => n.id);
      prompts = useAIPrompts().map((n) => n.id);
      return null;
    }
    counts.openCursor = 0;
    render(createElement(Notes));
    await waitFor(() => expect(notes).toEqual(["n1"]));
    await waitFor(() => expect(prompts).toEqual(["n2"]));
    expect(counts.openCursor).toBe(0);
  });
});
