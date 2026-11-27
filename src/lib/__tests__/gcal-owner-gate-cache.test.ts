// @vitest-environment jsdom
// MERGE-4: the calendar connector answers only the owner (passcode or Cloudflare Access), and
// the browser keeps its status for a day. A refusal must not be kept as "not connected", and a
// cached "connected" must not outlive the passcode it was given with.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "owner-passcode-123";
const GATE_ERROR = "Cloudflare Access authentication is required.";

// The server functions as deployed with MC_OWNER_PASSCODE and the connector keys set.
const state = vi.hoisted(() => ({
  serverPasscode: "owner-passcode-123",
  gatewayStatus: vi.fn(),
  gatewayRequest: vi.fn(),
}));
vi.mock("@/lib/googleCalendarGateway.functions", () => ({
  gcalGatewayStatus: state.gatewayStatus,
  gcalGatewayRequest: state.gatewayRequest,
}));

const passcodeHere = () => localStorage.getItem("mc-owner-passcode") || "";
const ownerHere = () => passcodeHere() === state.serverPasscode;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
  state.serverPasscode = OWNER;
  state.gatewayStatus.mockReset().mockImplementation(async () =>
    ownerHere() ? { available: true } : { available: false, reason: "owner-required" });
  state.gatewayRequest.mockReset().mockImplementation(async () => {
    if (!ownerHere()) throw new Error(GATE_ERROR);
    return { status: 200, body: JSON.stringify({ items: [{ id: "connector@example.com", primary: true }] }) };
  });
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  vi.resetModules();
  return {
    calendar: await import("@/lib/googleCalendar"),
    passcode: await import("@/lib/ownerPasscode"),
  };
}

/** This device's own Google sign-in with calendar access, and Google answering for it. */
function deviceSignIn() {
  localStorage.setItem("mc_google_access_token_v1", JSON.stringify({
    access_token: "device-token", expires_at: Date.now() + 3_600_000, scope: "https://www.googleapis.com/auth/calendar",
  }));
  const google = vi.fn(async () => new Response(JSON.stringify({ items: [{ id: "device@example.com", primary: true }] }), { status: 200 }));
  vi.stubGlobal("fetch", google);
  return google;
}

describe("calendar connector status behind the owner gate (MERGE-4)", () => {
  it("is not kept as 'not connected' when it was asked before the passcode was entered", async () => {
    const first = await open();
    let calendar = first.calendar;
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    first.passcode.saveOwnerPasscode(OWNER);
    // Same page: the answer was for no passcode, so it is asked again.
    expect(await calendar.refreshAppCalendarAccount()).toBe(true);
    expect(calendar.isGCalConnected()).toBe(true);
    // Next app open: the day-long answer is the owner's.
    ({ calendar } = await open());
    expect(await calendar.refreshAppCalendarAccount()).toBe(true);
    expect(calendar.isGCalConnected()).toBe(true);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(2);
  });

  it("a refusal is asked again on the next app open, not kept for a day", async () => {
    let { calendar } = await open();
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    // Nothing is kept on the device for a refusal.
    expect(localStorage.getItem("mc-gcal-app-account-v1")).toBeNull();
    // The app is opened again in a new tab (a reload keeps the tab's answer, see below).
    sessionStorage.clear();
    ({ calendar } = await open());
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(2);
    // Within one page it is asked once.
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(2);
  });

  // R3-5: a locked device pays the status call once per tab, not on every reload.
  it("keeps a refusal for a device without a passcode while the tab is open", async () => {
    let { calendar, passcode } = await open();
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    // Reloaded in the same tab: answered from the tab, no server call.
    ({ calendar, passcode } = await open());
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    expect(calendar.isGCalConnected()).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(1);
    // Entering the passcode asks again at once, in the same tab.
    passcode.saveOwnerPasscode(OWNER);
    expect(await calendar.refreshAppCalendarAccount()).toBe(true);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(2);
    // Locked again and reloaded: asked again, since the tab's earlier refusal was answered since.
    passcode.saveOwnerPasscode("");
    ({ calendar } = await open());
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(3);
    // Connect always asks.
    expect(await calendar.refreshAppCalendarAccount({ force: true })).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(4);
  });

  it("does not keep a refusal of a wrong passcode across reloads", async () => {
    let { calendar, passcode } = await open();
    passcode.saveOwnerPasscode("wrong-passcode");
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    ({ calendar, passcode } = await open());
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    expect(state.gatewayStatus).toHaveBeenCalledTimes(2);
  });

  it("stops using the connector once the owner locks this device", async () => {
    const first = await open();
    let calendar = first.calendar;
    first.passcode.saveOwnerPasscode(OWNER);
    expect(await calendar.refreshAppCalendarAccount()).toBe(true);
    first.passcode.saveOwnerPasscode("");
    // Same page: the "connected" answer belonged to the passcode just removed.
    expect(calendar.hasAppCalendarAccount()).toBe(false);
    expect(calendar.isGCalConnected()).toBe(false);
    ({ calendar } = await open());
    expect(await calendar.refreshAppCalendarAccount()).toBe(false);
    expect(calendar.isGCalConnected()).toBe(false);
    // Calendar calls use this device's own sign-in (none here), never the refused connector.
    const failure = await calendar.listCalendars().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(calendar.GCalAuthError);
    expect(state.gatewayRequest).not.toHaveBeenCalled();
  });

  it("falls back to this device's own Google sign-in when the connector refuses a cached owner", async () => {
    const { calendar, passcode } = await open();
    passcode.saveOwnerPasscode(OWNER);
    expect(await calendar.refreshAppCalendarAccount()).toBe(true);
    // The owner passcode was changed on the server since: the stored one is refused now.
    state.serverPasscode = "rotated-passcode";
    const google = deviceSignIn();
    expect(await calendar.listCalendars()).toEqual([expect.objectContaining({ id: "device@example.com" })]);
    expect(state.gatewayRequest).toHaveBeenCalledTimes(1);
    expect(String((google.mock.calls[0] as unknown[])[0])).toContain("https://www.googleapis.com/calendar/v3/users/me/calendarList");
    expect(calendar.hasAppCalendarAccount()).toBe(false);
    expect(localStorage.getItem("mc-gcal-app-account-v1")).toBeNull();
  });

  it("keeps the connector after a network failure, which is not a refusal", async () => {
    const { calendar, passcode } = await open();
    passcode.saveOwnerPasscode(OWNER);
    expect(await calendar.refreshAppCalendarAccount()).toBe(true);
    state.gatewayRequest.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const google = deviceSignIn();
    const failure = await calendar.listCalendars().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TypeError);
    expect(google).not.toHaveBeenCalled();
    expect(calendar.hasAppCalendarAccount()).toBe(true);
    expect(localStorage.getItem("mc-gcal-app-account-v1")).not.toBeNull();
  });
});
