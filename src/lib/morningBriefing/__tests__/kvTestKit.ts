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
