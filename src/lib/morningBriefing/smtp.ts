/**
 * Minimal SMTP client for sending the morning email from the owner's own Gmail
 * with a Google "app password" — no Google Cloud app, no third-party service.
 * The socket is injected so it runs on Cloudflare (`cloudflare:sockets`) and in tests.
 */

export interface SmtpSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): unknown;
}
export type SmtpConnect = (hostname: string, port: number) => SmtpSocket | Promise<SmtpSocket>;

export class SmtpError extends Error {
  override name = "SmtpError";
  constructor(message: string, public code: number, public kind: "auth" | "rejected" | "network") { super(message); }
}

export const GMAIL_SMTP = { hostname: "smtp.gmail.com", port: 465 };

/** "abcd efgh ijkl mnop" → "abcdefghijklmnop"; null when it can't be a Google app password. */
export function normalizeAppPassword(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\s-]+/g, "").toLowerCase();
  return /^[a-z]{16}$/.test(clean) ? clean : null;
}

/** Escape lines that start with "." and force CRLF line endings (RFC 5321 §4.5.2). */
export function dotStuff(data: string): string {
  const crlf = data.replace(/\r?\n/g, "\r\n");
  return crlf.split("\r\n").map((l) => (l.startsWith(".") ? `.${l}` : l)).join("\r\n");
}

const b64 = (s: string) => { let out = ""; for (const b of new TextEncoder().encode(s)) out += String.fromCharCode(b); return btoa(out); };

export async function smtpSend(
  connect: SmtpConnect,
  msg: { user: string; pass: string; from?: string; to?: string[]; data?: string },
  opts: { verifyOnly?: boolean; timeoutMs?: number; host?: { hostname: string; port: number } } = {},
): Promise<void> {
  const host = opts.host || GMAIL_SMTP;
  let socket: SmtpSocket;
  try { socket = await connect(host.hostname, host.port); }
  catch (e) { throw new SmtpError(`Couldn't reach Gmail (${(e as Error)?.message || e}).`, 0, "network"); }
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const deadline = Date.now() + (opts.timeoutMs ?? 30_000);

  const readReply = async (): Promise<{ code: number; text: string }> => {
    for (;;) {
      const lines = buffer.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i]!) || /^\d{3}$/.test(lines[i]!)) {
          const text = lines.slice(0, i + 1).join("\n");
          buffer = lines.slice(i + 1).join("\r\n");
          return { code: Number(lines[i]!.slice(0, 3)), text };
        }
      }
      if (Date.now() > deadline) throw new SmtpError("Gmail took too long to answer.", 0, "network");
      const { value, done } = await reader.read();
      if (done) throw new SmtpError("Gmail closed the connection unexpectedly.", 0, "network");
      buffer += decoder.decode(value, { stream: true });
    }
  };
  const send = (line: string) => writer.write(encoder.encode(`${line}\r\n`));
  const expect = async (ok: number[], what: string) => {
    const r = await readReply();
    if (!ok.includes(r.code)) {
      if (r.code === 535 || r.code === 534) {
        throw new SmtpError("Gmail refused the app password. Create a new one at myaccount.google.com/apppasswords and paste it again.", r.code, "auth");
      }
      throw new SmtpError(`Gmail rejected ${what} (${r.code} ${r.text.split("\n").pop()?.slice(4, 160) || ""}).`, r.code, "rejected");
    }
    return r;
  };

  try {
    await expect([220], "the connection");
    await send("EHLO mission-control.local");
    await expect([250], "the greeting");
    await send(`AUTH PLAIN ${b64(`\u0000${msg.user}\u0000${msg.pass}`)}`);
    await expect([235], "the sign-in");
    if (!opts.verifyOnly) {
      const clean = (s: string) => s.replace(/[\r\n<>]/g, "");
      await send(`MAIL FROM:<${clean(msg.from || msg.user)}>`);
      await expect([250], "the sender");
      for (const to of msg.to || []) { await send(`RCPT TO:<${clean(to)}>`); await expect([250, 251], "the recipient"); }
      await send("DATA");
      await expect([354], "the message start");
      await writer.write(encoder.encode(`${dotStuff(msg.data || "")}\r\n.\r\n`));
      await expect([250], "the message");
    }
    await send("QUIT");
    await readReply().catch(() => undefined);
  } finally {
    try { reader.releaseLock(); writer.releaseLock(); } catch { /* already closed */ }
    try { await socket.close(); } catch { /* ignore */ }
  }
}

/** TLS socket on Cloudflare Workers / Pages. */
export async function cloudflareSmtpConnect(): Promise<SmtpConnect> {
  const moduleName = "cloudflare:sockets";
  let mod: { connect?: (addr: { hostname: string; port: number }, o: { secureTransport: string; allowHalfOpen: boolean }) => SmtpSocket };
  try { mod = await import(/* @vite-ignore */ moduleName); }
  catch { throw new SmtpError("Sending with a Gmail app password only works on the live site.", 0, "network"); }
  if (!mod?.connect) throw new SmtpError("Sending with a Gmail app password only works on the live site.", 0, "network");
  const connect = mod.connect;
  return (hostname, port) => connect({ hostname, port }, { secureTransport: "on", allowHalfOpen: false });
}
