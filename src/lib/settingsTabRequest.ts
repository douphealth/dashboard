/**
 * Which Settings tab the next visit to Settings opens on, for actions elsewhere that point at
 * one (Today's morning-email warning opens Daily email). Kept in memory until Settings shows it.
 */
let requested: string | null = null;

export function requestSettingsTab(tab: string) {
  requested = tab;
}

/** The tab asked for, if any. Reading it does not clear it; Settings clears it once shown. */
export function requestedSettingsTab(): string | null {
  return requested;
}

export function clearRequestedSettingsTab() {
  requested = null;
}
