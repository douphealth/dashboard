// Shared fakes for the morning email tests: an in-memory KV namespace and a Gmail SMTP stand-in.
import type { BriefingEnv, KVLike } from "@/lib/morningBriefing.server";
import type { SmtpSocket } from "../smtp";

export type MemoryKv = KVLike & { map: Map<string, string> };

export function memoryKv(): MemoryKv {
  const map = new Map<string, string>();
  return {
    map,
    get: async (k) => map.get(k) ?? null,
    put: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
  };
}

export function fakeGmail(sent: string[], authOk = true) {
  return (): SmtpSocket => {
    const enc = new TextEncoder();
    let push: (s: string) => void = () => {};
    const readable = new ReadableStream<Uint8Array>({ start(c) { push = (s) => c.enqueue(enc.encode(s)); push("220 ready\r\n"); } });
    const writable = new WritableStream<Uint8Array>({ write(chunk) {
      const line = new TextDecoder().decode(chunk);
      sent.push(line);
      if (line.startsWith("EHLO")) push("250 ok\r\n");
      else if (line.startsWith("AUTH")) push(authOk ? "235 ok\r\n" : "535 no\r\n");
      else if (line.startsWith("MAIL") || line.startsWith("RCPT")) push("250 ok\r\n");
      else if (line.startsWith("DATA")) push("354 go\r\n");
      else if (line.startsWith("QUIT")) push("221 bye\r\n");
      else push("250 queued\r\n");
    } });
    return { readable, writable, close() {} };
  };
}

export const SITE_SECRET = "s".repeat(32);

export function briefingEnv(kv: KVLike | null, cronSecret = SITE_SECRET): BriefingEnv {
  return { kv, cronSecret, clientId: "", clientSecret: "", adminEmails: ["papalexios@gmail.com"] };
}

export interface FakeCalendarEvent {
  id: string;
  summary: string;
  status?: string;
  start: { date?: string; dateTime?: string };
  end: { date?: string; dateTime?: string };
}

/**
 * Google stand-in for the data copy: Drive device backups and calendars. `pageSize` splits each
 * calendar's events into pages (nextPageToken). Every request is logged.
 */
export function fakeGoogle(opts: {
  files: Record<string, Record<string, unknown>>;
  calendars: { id: string; primary?: boolean; events?: FakeCalendarEvent[] }[];
  pageSize?: number;
}) {
  const calls: string[] = [];
  const fetchStub = async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url.href);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/drive/v3/files") return json({ files: Object.keys(opts.files).map((id) => ({ id, name: `mission-control-sync-v2-${id}.json` })) });
    const file = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/)?.[1];
    if (file) return json(opts.files[decodeURIComponent(file)]);
    if (url.pathname.endsWith("/users/me/calendarList")) return json({ items: opts.calendars.map((c) => ({ id: c.id, summary: c.id, primary: c.primary, selected: true })) });
    const cal = url.pathname.match(/\/calendars\/([^/]+)\/events$/)?.[1];
    if (cal) {
      const events = opts.calendars.find((c) => c.id === decodeURIComponent(cal))?.events || [];
      const size = opts.pageSize || 250;
      const page = Number(url.searchParams.get("pageToken") || 0);
      const slice = events.slice(page * size, (page + 1) * size);
      return json({ items: slice, ...((page + 1) * size < events.length ? { nextPageToken: String(page + 1) } : {}) });
    }
    return new Response("not found", { status: 404 });
  };
  return { calls, fetch: fetchStub };
}

/** A device's Drive backup file. */
export function driveBackup(writerId: string, records: Record<string, { data: Record<string, unknown> | null; deleted?: boolean; updatedAt: string }>) {
  return {
    version: 2, writerId, updatedAt: "2026-11-15T10:00:00.000Z",
    records: Object.fromEntries(Object.entries(records).map(([k, r]) => [k, { data: r.data, deleted: !!r.deleted, updatedAt: r.updatedAt }])),
  };
}
