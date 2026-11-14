import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock3, ExternalLink, Eye, KeyRound, Mail, Plug, RefreshCw, Send, TriangleAlert, Unplug } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import {
  browserTimeZone, connectMorningBriefing, disconnectMorningBriefing, fetchMorningBriefingStatus,
  getServerReadiness, hasBrowserGoogleSession, previewMorningBriefing, saveGmailAppPassword, sendMorningBriefingNow,
  updateMorningBriefing, type MorningBriefingStatus,
} from "@/lib/morningBriefingClient";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const LIVE_SITE = "https://mission-control-21072026.pages.dev";
const RECIPIENT = "papalexios@gmail.com";
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

function formatNext(next: string | null, tz: string) {
  if (!next) return "";
  const [date, time] = next.split(" ");
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return `${day} at ${time} (${tz})`;
}

type Busy = null | "connect" | "status" | "send" | "preview" | "settings" | "disconnect" | "password";
const APP_PASSWORDS_URL = "https://myaccount.google.com/apppasswords";
const TWO_STEP_URL = "https://myaccount.google.com/signinoptions/twosv";

export default function DailyEmailSettings() {
  const [status, setStatus] = useState<MorningBriefingStatus | null>(null);
  const [readiness, setReadiness] = useState<{ automaticAvailable: boolean; serverReady: boolean } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [password, setPassword] = useState("");

  const run = useCallback(async <T,>(kind: Exclude<Busy, null>, fn: () => Promise<T>, success?: (v: T) => string | null) => {
    setBusy(kind);
    try {
      const value = await fn();
      const msg = success?.(value);
      if (msg) toast.success(msg);
      return value;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return undefined;
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    void getServerReadiness().then(setReadiness).catch(() => setReadiness({ automaticAvailable: false, serverReady: false }));
    if (hasBrowserGoogleSession()) void fetchMorningBriefingStatus().then(setStatus).catch(() => undefined);
  }, []);

  const automatic = status?.automaticAvailable ?? readiness?.automaticAvailable ?? false;
  const serverReady = status?.serverReady ?? readiness?.serverReady ?? false;
  const connected = !!status?.connected;
  const on = connected && status!.enabled && !status!.needsReconnect;
  const hour = status?.sendHour ?? 7;

  const connect = () => run("connect", () => connectMorningBriefing(hour), (s) => {
    setStatus(s);
    return "Daily email is on. You'll get it every morning.";
  });
  const googleMode = status?.mode === "google";
  const needsPassword = automatic && serverReady && !googleMode && (!connected || !!status?.needsReconnect);
  const savePassword = () => run("password", () => saveGmailAppPassword(password, hour), (s) => {
    setStatus(s);
    setPassword("");
    return `Daily email is on — every day at ${hourLabel(s.sendHour)}.`;
  });

  return (
    <section className="overflow-hidden rounded-3xl border border-border/60 bg-card">
      <div className="border-b border-border/50 bg-primary/[0.06] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-primary">
              <Mail size={14} /> Morning briefing · {hourLabel(hour)} every day
            </div>
            <h2 className="mt-2 font-display text-xl font-bold tracking-tight sm:text-2xl">Your whole day in one email.</h2>
            <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              Sent to <span className="font-semibold text-foreground">{RECIPIENT}</span> from your own Gmail: the three things to start with,
              today's calendar and best focus window, overdue and due tasks, bills, reminders, habits, what's coming this week,
              decisions waiting, site problems, top news and yesterday's wins.
            </p>
          </div>
          {connected ? (
            <Switch
              aria-label="Send the morning email"
              checked={status!.enabled}
              disabled={busy !== null}
              onCheckedChange={(enabled) => void run("settings", () => updateMorningBriefing({ enabled }), (s) => {
                setStatus(s);
                return enabled ? "Morning email turned on" : "Morning email paused";
              })}
            />
          ) : null}
        </div>
      </div>

      <div className="space-y-4 p-5 sm:p-6">
        {/* Status */}
        {on ? (
          <div className="flex items-start gap-3 rounded-2xl border border-primary/25 bg-primary/[0.06] p-4">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
            <div className="text-sm">
              <p className="font-semibold">On — next email {formatNext(status!.nextSend, status!.timeZone)}</p>
              <p className="mt-0.5 text-muted-foreground">
                Sending from {status!.connectedEmail}.{status!.lastSentAt ? ` Last sent ${new Date(status!.lastSentAt).toLocaleString()}.` : ""}
              </p>
              {status!.snapshotAt ? (
                <p className="mt-0.5 text-muted-foreground">Your data was last copied for the email {new Date(status!.snapshotAt).toLocaleString()} — it refreshes whenever Mission Control is open.</p>
              ) : status!.mode === "app-password" ? (
                <p className="mt-0.5 text-muted-foreground">Open Mission Control while signed in to Google so tomorrow's email includes your tasks and calendar.</p>
              ) : null}
              {status!.lastError ? <p className="mt-1 text-destructive">Last attempt: {status!.lastError}</p> : null}
            </div>
          </div>
        ) : status?.needsReconnect ? (
          <div className="flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/[0.06] p-4">
            <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
            <div className="text-sm">
              <p className="font-semibold">{googleMode ? "The morning email stopped — Google access needs renewing." : "The morning email stopped — Gmail refused the saved app password."}</p>
              <p className="mt-0.5 text-muted-foreground">{status.lastError || "Fix it below; it takes a minute."}</p>
            </div>
          </div>
        ) : connected ? (
          <div className="rounded-2xl border border-border/60 bg-muted/40 p-4 text-sm">
            <p className="font-semibold">Paused.</p>
            <p className="mt-0.5 text-muted-foreground">Turn the switch on to get it every morning again.</p>
          </div>
        ) : !automatic ? (
          <div className="rounded-2xl border border-border/60 bg-muted/40 p-4 text-sm">
            <p className="font-semibold">Automatic sending is set up on your live site.</p>
            <p className="mt-0.5 text-muted-foreground">
              Open <a className="font-semibold text-primary underline-offset-2 hover:underline" href={LIVE_SITE} target="_blank" rel="noreferrer">your live Mission Control</a> → Settings to turn it on.
              Here you can still preview it or send one now.
            </p>
          </div>
        ) : !serverReady ? (
          <div className="flex items-start gap-3 rounded-2xl border border-border/60 bg-muted/40 p-4 text-sm">
            <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
            <div>
              <p className="font-semibold">One server setting is still missing{status?.missing?.length ? `: ${status.missing.join(", ")}` : ""}.</p>
              <p className="mt-0.5 text-muted-foreground">Preview and Send now already work. Automatic sending starts once it's added.</p>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-border/60 bg-muted/40 p-4 text-sm">
            <p className="font-semibold">Not turned on yet — two steps, about a minute.</p>
            <p className="mt-0.5 text-muted-foreground">
              The email is sent from your own Gmail using a Google “app password”. No Google Cloud setup and no outside service.
            </p>
          </div>
        )}

        {needsPassword ? (
          <div className="space-y-3 rounded-2xl border border-primary/25 p-4">
            <div className="flex items-start gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">1</span>
              <div className="min-w-0 text-sm">
                <p className="font-semibold">Create an app password for Mission Control</p>
                <p className="mt-0.5 text-muted-foreground">
                  Sign in as {RECIPIENT}, type “Mission Control” as the name and click Create. If Google says app passwords aren't available,
                  turn on <a className="font-semibold text-primary underline-offset-2 hover:underline" href={TWO_STEP_URL} target="_blank" rel="noreferrer">2-Step Verification</a> first.
                </p>
                <Button asChild variant="outline" size="sm" className="mt-2">
                  <a href={APP_PASSWORDS_URL} target="_blank" rel="noreferrer"><ExternalLink /> Open Google app passwords</a>
                </Button>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">2</span>
              <form
                className="min-w-0 flex-1 text-sm"
                onSubmit={(e) => { e.preventDefault(); void savePassword(); }}
              >
                <label htmlFor="gmail-app-password" className="font-semibold">Paste the 16-letter password here</label>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Input
                    id="gmail-app-password"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="abcd efgh ijkl mnop"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="max-w-xs font-mono"
                  />
                  <Button type="submit" disabled={busy !== null || password.replace(/\s/g, "").length < 16}>
                    {busy === "password" ? <RefreshCw className="animate-spin" /> : <KeyRound />} Turn on daily email
                  </Button>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">Checked with Gmail first, then stored encrypted on your server. Nothing is sent until {hourLabel(hour)}.</p>
              </form>
            </div>
          </div>
        ) : null}

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {automatic && googleMode && status?.needsReconnect ? (
            <Button onClick={() => void connect()} disabled={busy !== null || !serverReady}>
              {busy === "connect" ? <RefreshCw className="animate-spin" /> : <Plug />} Reconnect Google
            </Button>
          ) : null}
          <Button variant="outline" disabled={busy !== null} onClick={() => void run("preview", previewMorningBriefing, (p) => { setPreview(p); return null; })}>
            {busy === "preview" ? <RefreshCw className="animate-spin" /> : <Eye />} Preview today's email
          </Button>
          <Button variant="outline" disabled={busy !== null} onClick={() => void run("send", sendMorningBriefingNow, (r) =>
            r.sent ? `Sent to ${RECIPIENT}` : `Not sent (${r.reason || "unknown reason"})`)}>
            {busy === "send" ? <RefreshCw className="animate-spin" /> : <Send />} Send it to me now
          </Button>
          {!status && automatic ? (
            <Button variant="ghost" disabled={busy !== null} onClick={() => void run("status", fetchMorningBriefingStatus, (s) => { setStatus(s); return null; })}>
              {busy === "status" ? <RefreshCw className="animate-spin" /> : <RefreshCw />} Check status
            </Button>
          ) : null}
        </div>

        {connected ? (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border/60 p-4 text-sm">
            <Clock3 className="h-4 w-4 text-primary" />
            <label htmlFor="briefing-hour" className="font-semibold">Send at</label>
            <select
              id="briefing-hour"
              value={hour}
              disabled={busy !== null}
              onChange={(e) => void run("settings", () => updateMorningBriefing({ sendHour: Number(e.target.value), timeZone: browserTimeZone() }), (s) => {
                setStatus(s);
                return `Morning email moved to ${hourLabel(s.sendHour)}`;
              })}
              className="rounded-xl border border-input bg-background px-3 py-1.5 font-semibold"
            >
              {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
            <span className="text-muted-foreground">{status!.timeZone}</span>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto text-muted-foreground"
              disabled={busy !== null}
              onClick={() => { if (window.confirm(googleMode ? "Stop the morning email and remove its Google access?" : "Stop the morning email and delete the saved app password?")) void run("disconnect", disconnectMorningBriefing, (s) => { setStatus(s); return "Morning email disconnected"; }); }}
            >
              <Unplug /> Disconnect
            </Button>
          </div>
        ) : null}
      </div>

      <Dialog open={!!preview} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-h-[92dvh] max-w-3xl overflow-hidden p-0">
          <DialogHeader className="border-b border-border/60 px-5 py-4">
            <DialogTitle className="text-base">{preview?.subject}</DialogTitle>
            <DialogDescription>Exactly what lands in {RECIPIENT}, built from your latest saved data.</DialogDescription>
          </DialogHeader>
          {preview ? (
            <iframe title="Morning email preview" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={preview.html} className="h-[75dvh] w-full bg-background" />
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
