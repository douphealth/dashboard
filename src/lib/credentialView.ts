import type { CredentialVault } from "./db";

/**
 * Read-side helpers for the Credentials page. Rows can arrive through sync,
 * backup restores or older builds without every field, so nothing here may
 * assume a string is present.
 */
const text = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));

export function loginUrl(url: unknown) {
  const value = text(url).trim();
  if (!value) return "";
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

export function credentialMatchesSearch(credential: Partial<CredentialVault>, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const fields = [credential.label, credential.service, credential.category, credential.username, credential.url, credential.notes];
  return (
    fields.some(value => text(value).toLowerCase().includes(q)) ||
    (Array.isArray(credential.tags) ? credential.tags : []).some(tag => text(tag).toLowerCase().includes(q))
  );
}

export type CredentialSortMode = "label" | "service" | "category" | "newest";

export function compareCredentials(a: Partial<CredentialVault>, b: Partial<CredentialVault>, mode: CredentialSortMode) {
  if (mode === "newest") return text(b.createdAt).localeCompare(text(a.createdAt));
  if (mode === "service") return (text(a.service) || text(a.label)).localeCompare(text(b.service) || text(b.label));
  if (mode === "category") return text(a.category).localeCompare(text(b.category)) || text(a.label).localeCompare(text(b.label));
  return text(a.label).localeCompare(text(b.label));
}
