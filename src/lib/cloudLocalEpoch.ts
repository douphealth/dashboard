// A device-local counter that changes whenever this device's records are replaced
// wholesale (a version restore). Cloud sync remembers the value it last verified
// against; a different value makes the next sync do a full check instead of trusting
// that local data still matches what it last applied. Never synced or exported.
const EPOCH_KEY = "mc-cloud-local-epoch-v1";

/** The current epoch, or null when device storage is unreadable (then nothing is trusted). */
export function readCloudLocalEpoch(): string | null {
  try {
    return localStorage.getItem(EPOCH_KEY) ?? "0";
  } catch {
    return null;
  }
}

/** Call after local records were replaced outside normal edits. */
export function bumpCloudLocalEpoch(): void {
  try {
    localStorage.setItem(
      EPOCH_KEY,
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    );
  } catch {
    /* unreadable storage already disables the fast path */
  }
}
