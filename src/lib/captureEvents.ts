export const VOICE_CAPTURE_OPEN_EVENT = "mc:voice-capture-open";
/** Opens the photo / file / paste capture flow without the floating dock. */
export const SNAP_CAPTURE_OPEN_EVENT = "mc:snap-capture-open";
/** Opens the typed quick-capture dialog from the top bar. */
export const QUICK_CAPTURE_OPEN_EVENT = "mc:quick-capture-open";

export type SnapCaptureMode = "camera" | "gallery" | "file" | "paste";

/** Must be called synchronously inside a tap handler so the browser allows the camera / mic. */
export function openVoiceCapture(type?: "tasks") {
  window.dispatchEvent(new CustomEvent(VOICE_CAPTURE_OPEN_EVENT, { detail: { type } }));
}
export function openSnapCapture(mode: SnapCaptureMode) {
  window.dispatchEvent(new CustomEvent(SNAP_CAPTURE_OPEN_EVENT, { detail: { mode } }));
}
export function openQuickCapture() {
  window.dispatchEvent(new Event(QUICK_CAPTURE_OPEN_EVENT));
}
