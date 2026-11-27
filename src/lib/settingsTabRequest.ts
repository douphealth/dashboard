/**
 * Which Settings tab to show, for actions elsewhere that point at one (Today's morning-email
 * warning opens Daily email). An open Settings page switches at once; otherwise the request is
 * kept in memory until the next visit to Settings shows it.
 */
let requested: string | null = null;
const listeners = new Set<(tab: string) => void>();

export function requestSettingsTab(tab: string) {
  requested = tab;
  listeners.forEach((listener) => listener(tab));
}

/** The tab asked for, if any. Reading it does not clear it; Settings clears it once shown. */
export function requestedSettingsTab(): string | null {
  return requested;
}

export function clearRequestedSettingsTab() {
  requested = null;
}

/** An open Settings page hears requests made while it is showing (it does not remount). */
export function onSettingsTabRequest(listener: (tab: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
