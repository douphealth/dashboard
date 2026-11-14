import { describe, expect, it } from "vitest";
import { dotStuff, normalizeAppPassword, smtpSend, SmtpError, type SmtpSocket } from "./smtp";

function scripted(replies: Record<string, string>) {
  const written: string[] = [];
  const enc = new TextEncoder();
  let push: (s: string) => void = () => {};
  const readable = new ReadableStream<Uint8Array>({ start(c) { push = (s) => c.enqueue(enc.encode(s)); push("220 smtp.gmail.com ready\r\n"); } });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      const line = new TextDecoder().decode(chunk);
      written.push(line);
      const key = Object.keys(replies).find((k) => line.startsWith(k));
      if (key) push(replies[key]!);
    },
  });
  const socket: SmtpSocket = { readable, writable, close() {} };
  return { socket, written };
}

const OK = { EHLO: "250-smtp.gmail.com\r\n250-AUTH PLAIN\r\n250 SMTPUTF8\r\n", AUTH: "235 2.7.0 Accepted\r\n", MAIL: "250 OK\r\n", RCPT: "250 OK\r\n", DATA: "354 Go ahead\r\n", "From:": "250 2.0.0 OK queued\r\n", QUIT: "221 bye\r\n" };

describe("Gmail app-password sending", () => {
  it("accepts only 16-letter app passwords, spaces allowed", () => {
    expect(normalizeAppPassword("abcd efgh ijkl mnop")).toBe("abcdefghijklmnop");
    expect(normalizeAppPassword("my password")).toBeNull();
    expect(normalizeAppPassword("abcd1234abcd1234")).toBeNull();
  });

  it("escapes lines starting with a dot", () => {
    expect(dotStuff("a\n.b\r\n..c")).toBe("a\r\n..b\r\n...c");
  });

  it("signs in, sends to the recipient and ends the message", async () => {
    const { socket, written } = scripted(OK);
    await smtpSend(() => socket, { user: "me@gmail.com", pass: "abcdefghijklmnop", to: ["papalexios@gmail.com"], data: "From: x\r\n\r\nhello" });
    expect(written.some((l) => l === "RCPT TO:<papalexios@gmail.com>\r\n")).toBe(true);
    expect(written.find((l) => l.startsWith("From:"))!.endsWith("\r\n.\r\n")).toBe(true);
  });

  it("reports a wrong app password as an auth problem", async () => {
    const { socket } = scripted({ ...OK, AUTH: "535-5.7.8 Username and Password not accepted.\r\n535 5.7.8 Learn more\r\n" });
    await expect(smtpSend(() => socket, { user: "me@gmail.com", pass: "x" }, { verifyOnly: true }))
      .rejects.toMatchObject({ kind: "auth", code: 535 } satisfies Partial<SmtpError>);
  });
});
