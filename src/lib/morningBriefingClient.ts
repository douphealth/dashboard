import {
  GDRIVE_APPDATA_SCOPE, GMAIL_SEND_SCOPE, GOOGLE_EMAIL_SEND_SCOPES, GOOGLE_SCOPES,
  googleTokenHasScopes, readGoogleToken, requestGoogleOfflineCode, requestGoogleToken,
} from "@/lib/googleDirectAuth";
import { OWNER_PASSCODE_HEADER, readOwnerPasscode } from "@/lib/ownerPasscode";

/** Non-secret proof of life from the scheduled email sender (the Cloudflare Worker). */
export interface SenderHeartbeat {
  at: string;
  build: string | null;
  reason: string;
  sent: boolean;
  error: string | null;
}
export type TodayOutcome = "sent" | "failed" | "skipped" | "pending" | "off";

export interface MorningBriefingStatus {
  ok: boolean;
  automaticAvailable: boolean;
  serverReady: boolean;
  missing: string[];
  connected: boolean;
  connectedEmail: string | null;
  recipient: string;
  enabled: boolean;
  sendHour: number;
  timeZone: string;
  nextSend: string | null;
  lastSentAt: string | null;
  lastSubject: string | null;
  lastError: string | null;
  lastAttemptAt?: string | null;
  needsReconnect: boolean;
  mode?: "google" | "app-password";
  snapshotAt?: string | null;
  /** Why the server has no readable data copy ("missing", "unreadable"), if so. */
  snapshotProblem?: string | null;
  dataWarning?: { problem: string; ageHours: number | null; at: string } | null;
  /** The sender checked in within the last two hours. */
  senderHealthy?: boolean;
  heartbeat?: SenderHeartbeat | null;
  todayOutcome?: TodayOutcome;
  /** Why no email will arrive although it is switched on (never checked in, silent, failing). */
  senderProblem?: string | null;
}

export interface SenderHealth {
  ok: boolean;
  active: boolean;
  senderHealthy: boolean;
  heartbeat: SenderHeartbeat | null;
  todayOutcome: TodayOutcome;
  lastSentAt: string | null;
  lastAttemptAt: string | null;
  problem: string | null;
  /** "sender": no email is sent (a fault); "data": the last one was built from old or missing data (a warning). */
  problemKind?: "sender" | "data" | null;
  /** The last email was built without, or from old, data. */
  dataWarning?: { problem: string; ageHours: number | null; at: string } | null;
}

const ENDPOINT = "/api/public/morning-briefing";
const OFFLINE_SCOPES = [
  "openid", "email",
  GMAIL_SEND_SCOPE, GDRIVE_APPDATA_SCOPE, "https://www.googleapis.com/auth/calendar.readonly",
].join(" ");

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Athens";

async function googleToken(withGmail = false) {
  const needed = withGmail ? [GDRIVE_APPDATA_SCOPE, GMAIL_SEND_SCOPE] : [GDRIVE_APPDATA_SCOPE];
  const existing = readGoogleToken();
  if (existing && googleTokenHasScopes(existing, needed)) return existing.access_token;
  const fresh = await requestGoogleToken({ scope: withGmail ? GOOGLE_EMAIL_SEND_SCOPES : GOOGLE_SCOPES });
  return fresh.access_token;
}

async function call<T>(body: Record<string, unknown>, opts: { withGmail?: boolean; auth?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.auth !== false) headers.Authorization = `Bearer ${await googleToken(opts.withGmail)}`;
  const res = await fetch(ENDPOINT, { method: "POST", cache: "no-store", headers, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!res.ok || data.ok === false) throw new Error(data.error || `Daily email request failed (${res.status}).`);
  return data;
}

export async function getServerReadiness(): Promise<{ automaticAvailable: boolean; serverReady: boolean }> {
  const res = await fetch(ENDPOINT, { cache: "no-store" });
  const data = await res.json().catch(() => ({}));
  return { automaticAvailable: data.automaticAvailable === true, serverReady: data.serverReady === true };
}

/** Status needs a Google sign-in; only call when one already exists or on a click. */
export function hasBrowserGoogleSession() {
  const t = readGoogleToken();
  return !!t && googleTokenHasScopes(t, [GDRIVE_APPDATA_SCOPE]);
}

export const fetchMorningBriefingStatus = () => call<MorningBriefingStatus>({ action: "status" });

export async function connectMorningBriefing(sendHour: number): Promise<MorningBriefingStatus> {
  const { code, clientId } = await requestGoogleOfflineCode({ scope: OFFLINE_SCOPES });
  return call<MorningBriefingStatus>({ action: "connect", code, clientId, timeZone: browserTimeZone(), sendHour }, { auth: false });
}

export const updateMorningBriefing = (changes: { enabled?: boolean; sendHour?: number; timeZone?: string }) =>
  call<MorningBriefingStatus>({ action: "settings", ...changes });

export const disconnectMorningBriefing = () => call<MorningBriefingStatus>({ action: "disconnect" });

export const previewMorningBriefing = () =>
  call<{ subject: string; html: string; recordCount: number }>({ action: "preview", timeZone: browserTimeZone() });

/** Sends today's briefing now — through the saved connection, or this browser's Google sign-in. */
export async function sendMorningBriefingNow(): Promise<{ sent: boolean; subject?: string; via?: string; reason?: string }> {
  try {
    return await call({ action: "send-now", timeZone: browserTimeZone() });
  } catch (error) {
    // Without a saved connection the browser's own sign-in must include Gmail sending.
    if (/insufficient|permission|scope/i.test(String((error as Error)?.message))) {
      return call({ action: "send-now", timeZone: browserTimeZone() }, { withGmail: true });
    }
    throw error;
  }
}

// ─── The email's data copy, kept fresh from any page ─────────────────────────
// The 07:00 email is built from an encrypted copy of your data on the server. A
// shell-level keeper refreshes it from whichever page is open: two minutes after
// a change or a completed cloud push (at most every ten minutes), when the page
// is hidden or closed, and every 30 minutes while visible (calendar and other
// devices). With a Google sign-in the server reads the synced Drive backup and
// 14 days of calendar; without one, a device that has finished a cloud pull
// sends its own records (owner passcode or Cloudflare Access), merged on the
// server record by record so a stale device never undoes newer changes or
// brings back a deleted record. A browser that never finished a pull (new,
// private, cleared) sends nothing: it holds only starter records.

export const SNAPSHOT_AFTER_CHANGE_MS = 2 * 60_000;
export const SNAPSHOT_MIN_GAP_MS = 10 * 60_000;
export const SNAPSHOT_FALLBACK_MS = 30 * 60_000;
/** The keeper asks whether the server keeps a copy only after the first screen has settled. */
export const SNAPSHOT_READINESS_DELAY_MS = 15_000;
/** Shared by every tab, so two tabs do not both refresh. */
const SNAPSHOT_AT_KEY = "mc-briefing-snapshot-at";
/** A copy sent while the page closes must fit the browser's keepalive limit. */
const KEEPALIVE_MAX_BYTES = 60_000;

export type SnapshotRoute = "google" | "device";

export interface SnapshotKeeperDeps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** How a copy can be sent right now, or null to wait (offline, sync settling, not set up). */
  route(): SnapshotRoute | null;
  send(route: SnapshotRoute, opts: { keepalive: boolean }): Promise<boolean>;
  readLastRun(): number;
  writeLastRun(ms: number): void;
}

/** The refresh schedule, free of browser APIs so it can be tested with a fake clock. */
export function createSnapshotKeeper(deps: SnapshotKeeperDeps) {
  let pendingSince = 0;
  let lastChangeAt = 0;
  let timer: unknown = null;
  let inFlight: Promise<boolean> | null = null;

  const schedule = () => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    if (!pendingSince) return;
    const at = Math.max(lastChangeAt + SNAPSHOT_AFTER_CHANGE_MS, deps.readLastRun() + SNAPSHOT_MIN_GAP_MS);
    timer = deps.setTimer(() => { timer = null; void run(false); }, Math.max(0, at - deps.now()));
  };

  function run(keepalive: boolean): Promise<boolean> {
    if (inFlight) return inFlight;
    const route = deps.route();
    // Not possible now: the next change, push or the fallback tries again.
    if (!route) return Promise.resolve(false);
    const covered = lastChangeAt;
    deps.writeLastRun(deps.now());
    inFlight = deps.send(route, { keepalive })
      .catch(() => false)
      .then((ok) => {
        // A change made while the copy was being sent is still pending.
        if (ok && lastChangeAt <= covered) pendingSince = 0;
        return ok;
      })
      .finally(() => { inFlight = null; schedule(); });
    return inFlight;
  }

  return {
    /** Something changed here (an edit, collected data, a completed push). */
    noteChange() {
      lastChangeAt = deps.now();
      if (!pendingSince) pendingSince = lastChangeAt;
      schedule();
    },
    /** Called every few minutes while the page is visible: the slow fallback. */
    tick() {
      if (deps.now() - deps.readLastRun() < SNAPSHOT_FALLBACK_MS) return;
      // With Google the copy also refreshes the calendar and other devices' changes.
      if (pendingSince || deps.route() === "google") void run(false);
    },
    /** The page is being hidden or closed: send now if something changed since the last copy. */
    flush() {
      if (!pendingSince || deps.now() - deps.readLastRun() < 60_000) return Promise.resolve(false);
      return run(true);
    },
    pending: () => pendingSince > 0,
    dispose() { if (timer !== null) deps.clearTimer(timer); timer = null; },
  };
}

/** The parts of cloud sync the keeper reads (passed in so this module stays out of the shell bundle). */
export interface KeeperCloud {
  getCloudStatus(): string;
  getPendingCloudCount(): number;
  getLastCloudSync(): string | null;
  cloudNeedsReconnect(): boolean;
  onCloudStatus(cb: (status: "signed-out" | "connecting" | "syncing" | "synced" | "offline" | "error", error: string | null) => void): () => void;
  onDirtyRecordsChange(cb: () => void): () => void;
}

/**
 * Which way this device can refresh the copy. Google when signed in with nothing waiting to
 * sync (the server then reads Drive, which has everything). Otherwise this device's own
 * records, but only once it has finished a cloud pull, so it holds the owner's records and
 * other devices' deletes. A browser that never finished one (new phone, private window,
 * after "Clear all") holds only starter records stamped "now" and sends nothing.
 */
export function snapshotRoute(
  cloud: Pick<KeeperCloud, "getCloudStatus" | "getPendingCloudCount" | "getLastCloudSync">,
  googleSignedIn: boolean,
  hasPasscode = false,
): SnapshotRoute | null {
  const status = cloud.getCloudStatus();
  if (googleSignedIn && status === "synced" && cloud.getPendingCloudCount() === 0) return "google";
  if (status === "connecting" || status === "syncing" || status === "offline") return null;
  // Signed in with changes still on their way to Drive: Google follows once they are pushed,
  // unless the owner passcode lets this device send them directly.
  if (googleSignedIn && !hasPasscode) return null;
  return cloud.getLastCloudSync() ? "device" : null;
}

async function reportSnapshot(status: "ok" | "error" | "not-configured", detail: string) {
  try {
    const { reportSync } = await import("@/lib/reliability");
    await reportSync("briefing-snapshot", status === "ok"
      ? { status, label: "Email snapshot", detail }
      : { status, label: "Email snapshot", error: detail.slice(0, 200) });
  } catch { /* health reporting never breaks the caller */ }
}

const GATE_REFUSALS = new Set(["access-required", "access-not-configured"]);

/** Why the owner gate refused this device, and whether that is a fault or just not set up here. */
export function gateRefusal(code: string | undefined, hasPasscode: boolean): { status: "error" | "not-configured"; error: string } | null {
  if (!code || !GATE_REFUSALS.has(code)) return null;
  if (!hasPasscode)
    return { status: "not-configured", error: "Refreshing the email's data copy needs a Google sign-in or the owner passcode on this device." };
  return code === "access-not-configured"
    ? { status: "error", error: "The site has no owner passcode (MC_OWNER_PASSCODE) or Cloudflare Access set up, so this device cannot refresh the email's data copy without Google." }
    : { status: "error", error: "The owner passcode on this device was refused: enter the current one in Settings, or sign in to Google." };
}

async function postSnapshot(body: Record<string, unknown>, headers: Record<string, string>, keepalive: boolean) {
  const text = JSON.stringify(body);
  const res = await fetch(ENDPOINT, {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", ...headers }, body: text,
    keepalive: keepalive && text.length <= KEEPALIVE_MAX_BYTES,
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; code?: string };
  return { ok: res.ok && data.ok !== false, error: data.error || `HTTP ${res.status}`, code: data.code };
}

let keeperInstalled = false;
let activeKeeperNote: (() => void) | null = null;

/** Start the keeper for this tab. Returns a function that stops it. */
export function installBriefingSnapshotKeeper(cloud: KeeperCloud): () => void {
  if (typeof window === "undefined" || keeperInstalled) return () => {};
  keeperInstalled = true;
  let serverReady: boolean | null = null;
  /** The passcode ("" for none) the owner gate last refused; that device route waits until it changes. */
  let refusedWith: string | null = null;
  let changedKeys = new Set<string>();
  const seen = new Map<string, string>();
  let sawPending = false;

  const send = async (route: SnapshotRoute, { keepalive }: { keepalive: boolean }) => {
    const { readDeviceUpload, readHealthRows } = await import("@/lib/morningBriefing/deviceSnapshot");
    const health = await readHealthRows();
    const sentKeys = new Set(changedKeys);
    let result: { ok: boolean; error: string; code?: string };
    if (route === "google") {
      // Only a token already here: never open a Google window from the background.
      const token = readGoogleToken();
      if (!token || !googleTokenHasScopes(token, [GDRIVE_APPDATA_SCOPE])) return false;
      result = await postSnapshot({ action: "snapshot", timeZone: browserTimeZone(), health }, { Authorization: `Bearer ${token.access_token}` }, keepalive);
    } else {
      const lastPullAt = cloud.getLastCloudSync();
      if (!lastPullAt) return false;
      const upload = await readDeviceUpload({ lastPullAt, changedKeys: sentKeys, deltaOnly: keepalive });
      const passcode = readOwnerPasscode();
      result = await postSnapshot(
        { action: "snapshot-local", timeZone: browserTimeZone(), records: upload.records, health, lastPullAt },
        passcode ? { [OWNER_PASSCODE_HEADER]: passcode } : {}, keepalive);
      const refusal = result.ok ? null : gateRefusal(result.code, !!passcode);
      if (refusal) {
        // Asking again with the same (or no) passcode would only be refused again.
        refusedWith = passcode || "";
        await reportSnapshot(refusal.status, refusal.error);
        return false;
      }
    }
    if (result.ok) changedKeys = new Set([...changedKeys].filter((key) => !sentKeys.has(key)));
    await reportSnapshot(result.ok ? "ok" : "error", result.ok ? (route === "google" ? "Copied from Google Drive with 14 days of calendar" : "Copied from this device") : result.error);
    return result.ok;
  };

  const route = (): SnapshotRoute | null => {
    if (!serverReady || navigator.onLine === false) return null;
    const passcode = readOwnerPasscode() || "";
    const chosen = snapshotRoute(cloud, hasBrowserGoogleSession(), !!passcode);
    return chosen === "device" && refusedWith === passcode ? null : chosen;
  };

  const keeper = createSnapshotKeeper({
    now: () => Date.now(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    route,
    send,
    readLastRun: () => { try { return Number(localStorage.getItem(SNAPSHOT_AT_KEY) || 0); } catch { return 0; } },
    writeLastRun: (ms) => { try { localStorage.setItem(SNAPSHOT_AT_KEY, String(ms)); } catch { /* per-tab only */ } },
  });

  // Note which records changed here (the journal), so a copy sent later still includes them
  // after cloud sync has acknowledged and forgotten them.
  let reading: Promise<void> | null = null;
  let again = false;
  const captureJournal = () => {
    if (reading) { again = true; return; }
    reading = (async () => {
      const { readPendingJournal } = await import("@/lib/morningBriefing/deviceSnapshot");
      do {
        again = false;
        let fresh = false;
        for (const [key, change] of Object.entries(await readPendingJournal())) {
          if (seen.get(key) === change.changedAt) continue;
          seen.set(key, change.changedAt);
          changedKeys.add(key);
          fresh = true;
        }
        if (fresh) keeper.noteChange();
      } while (again);
    })().catch(() => undefined).finally(() => { reading = null; });
  };

  const offDirty = cloud.onDirtyRecordsChange(() => {
    if (cloud.getPendingCloudCount() > 0) { sawPending = true; captureJournal(); }
  });
  const offStatus = cloud.onCloudStatus((status: string) => {
    if (status !== "synced") return;
    // A completed push: Drive now has this device's changes.
    if (sawPending && cloud.getPendingCloudCount() === 0) { sawPending = false; keeper.noteChange(); }
    else keeper.tick();
  });
  activeKeeperNote = captureJournal;
  const onHide = () => { if (document.visibilityState === "hidden") void keeper.flush(); };
  const onPageHide = () => { void keeper.flush(); };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onPageHide);
  const interval = window.setInterval(() => { if (document.visibilityState === "visible") keeper.tick(); }, 5 * 60_000);

  // Only the live site keeps a copy (it needs storage and DIGEST_CRON_SECRET). Asked once,
  // after the first screen has settled; until then nothing is sent.
  const readiness = window.setTimeout(() => {
    void getServerReadiness()
      .then(({ serverReady: ready }) => {
        serverReady = ready;
        if (!ready) return;
        captureJournal();
        keeper.tick();
      })
      .catch(() => { serverReady = false; });
  }, SNAPSHOT_READINESS_DELAY_MS);

  return () => {
    keeperInstalled = false;
    activeKeeperNote = null;
    keeper.dispose();
    offDirty();
    offStatus();
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", onPageHide);
    window.clearInterval(interval);
    window.clearTimeout(readiness);
  };
}

/** Collected data or a Worker merge landed: refresh the copy soon (no-op until the keeper runs). */
export function noteBriefingDataChanged() {
  activeKeeperNote?.();
}

/**
 * `failed: "site"`: the site was reached but gave no usable answer (a server error, a preview
 * without the route, no answer in time). `failed: "network"`: it could not be reached (offline).
 */
type HealthAnswer = { health: SenderHealth } | { refused: true } | { failed: "site" | "network" };
/** A health check that has not answered by then is given up, so the next one can run. */
const HEALTH_TIMEOUT_MS = 15_000;

/** The health action's answer, its owner-gate refusal, or no answer at all (offline, server error). */
async function askSenderHealth(passcode: string): Promise<HealthAnswer> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS) : null;
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (passcode) headers[OWNER_PASSCODE_HEADER] = passcode;
    const res = await fetch(ENDPOINT, {
      method: "POST", cache: "no-store", headers, body: JSON.stringify({ action: "health" }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const data = (await res.json().catch(() => null)) as (SenderHealth & { code?: string }) | null;
    if (res.ok && data?.ok) return { health: data };
    return data && GATE_REFUSALS.has(data.code ?? "") ? { refused: true } : { failed: "site" };
  } catch {
    return { failed: controller?.signal.aborted ? "site" : "network" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Sender health for Today. Needs Cloudflare Access or the owner passcode, never a Google
 * sign-in. Returns null when this device cannot ask (locked, offline, local preview).
 */
export async function fetchSenderHealth(): Promise<SenderHealth | null> {
  const answer = await askSenderHealth(readOwnerPasscode());
  return "health" in answer ? answer.health : null;
}

const HEALTH_AT_KEY = "mc-briefing-health-at";
/**
 * The passcode ("" for none) the owner gate last refused the health check with, in this tab.
 * Today does not ask again with it, but does as soon as the stored passcode changes.
 */
let healthRefusedWith: string | null = null;
/** One check at a time: a second Today mount while one is asking shows nothing twice. */
let healthChecking = false;
/**
 * When the site last answered the check with an error, in this tab. Such an answer rarely
 * changes within minutes (a server fault, a preview without the route), so Today waits a few
 * minutes instead of asking on every visit. Being offline is not such an answer.
 */
let healthFailedAt: number | null = null;
const HEALTH_RETRY_AFTER_ERROR_MS = 5 * 60_000;

/**
 * At most once an hour per device: the morning email's problem, if it has one. Only a real
 * answer starts the hour, so a device that could not ask yet (locked, offline) asks again once
 * it can. Behind Cloudflare Access there is no passcode, so a device without one still asks.
 */
export async function morningEmailProblem(now = Date.now()): Promise<string | null> {
  if (typeof window === "undefined") return null;
  try {
    if (now - Number(localStorage.getItem(HEALTH_AT_KEY) || 0) < 60 * 60_000) return null;
  } catch { /* storage unavailable: ask anyway */ }
  const passcode = readOwnerPasscode();
  if (healthRefusedWith === passcode || healthChecking) return null;
  if (healthFailedAt !== null && now >= healthFailedAt && now - healthFailedAt < HEALTH_RETRY_AFTER_ERROR_MS) return null;
  healthChecking = true;
  let answer: HealthAnswer;
  try { answer = await askSenderHealth(passcode); } finally { healthChecking = false; }
  if ("refused" in answer) healthRefusedWith = passcode;
  if ("failed" in answer && answer.failed === "site") healthFailedAt = now;
  if (!("health" in answer)) return null;
  const health = answer.health;
  healthRefusedWith = null;
  healthFailedAt = null;
  try { localStorage.setItem(HEALTH_AT_KEY, String(now)); } catch { /* asked again on the next visit */ }
  // Collector health on this device, so Today's attention list and the panel show it too.
  try {
    const { reportSync } = await import("@/lib/reliability");
    await reportSync("email-sender", !health.active
      ? { status: "not-configured", label: "Morning email" }
      : health.problem
        // Old data behind a sent email is a warning on Today, not a failing sender.
        ? { status: health.problemKind === "data" ? "stale" : "error", label: "Morning email", error: health.problem.slice(0, 200) }
        : { status: "ok", label: "Morning email", detail: health.lastSentAt ? `Last sent ${health.lastSentAt}` : undefined });
  } catch { /* health reporting never breaks the caller */ }
  return health.active ? health.problem : null;
}

/** Saves a Gmail app password (checked with Gmail first) and turns the daily email on. */
export const saveGmailAppPassword = (password: string, sendHour: number) =>
  call<MorningBriefingStatus>({ action: "app-password", password, sendHour, timeZone: browserTimeZone() });
