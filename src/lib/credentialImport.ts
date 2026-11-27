import type { CredentialVault } from "./db";
import { credentialIdentity } from "./dedup";
import { encrypt, decryptOrNull } from "./encryption";
import { isSecretKey } from "./secrets";

/** Transient marker: this imported row replaces an unreadable secret on the stored entry with this id. */
export const HEAL_FIELD = "__healsSecretOf";

const SECRET_FIELDS = ["password", "apiKey"] as const;
type SecretField = (typeof SECRET_FIELDS)[number];
/** Every field the vault record defines; only password and apiKey are stored encrypted. */
const VAULT_FIELDS = new Set(["id", "label", "service", "url", "username", "password", "apiKey", "notes", "category", "createdAt", "tags"]);
const CIPHERTEXT = /^(mcenc:v[23]:|wcapi:)/;

const text = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));

/**
 * Fill the string fields a vault row needs. Rows can arrive through sync, restores or
 * older builds with only a label; without this, one such row crashes the whole page.
 * Identity inputs are only defaulted ('' stays ''), so credentialIdentity is unchanged.
 */
export function normalizeCredentialRecord<T extends Partial<CredentialVault>>(row: T): T & CredentialVault {
  const tags = Array.isArray(row.tags)
    ? row.tags.map(text).filter(Boolean)
    : typeof (row.tags as unknown) === "string" ? text(row.tags).split(",").map(tag => tag.trim()).filter(Boolean) : [];
  return {
    ...row,
    label: text(row.label),
    service: text(row.service),
    url: text(row.url),
    username: text(row.username),
    password: text(row.password),
    apiKey: text(row.apiKey),
    notes: text(row.notes),
    category: text(row.category).trim() || "General",
    createdAt: text(row.createdAt),
    tags,
  } as T & CredentialVault;
}

/** A secret under a key the vault does not encrypt would be stored and synced in plaintext. */
export function unmappedSecretFields(row: Record<string, unknown>): string[] {
  return Object.keys(row).filter(key => !VAULT_FIELDS.has(key) && !key.startsWith("__") && isSecretKey(key) && text(row[key]) !== "");
}

type Variant = { row: Partial<CredentialVault>; plain: Partial<Record<SecretField, string | null>> };

async function plaintextOf(variant: Variant, field: SecretField): Promise<string | null> {
  if (!(field in variant.plain)) variant.plain[field] = variant.row[field] ? await decryptOrNull(String(variant.row[field])) : "";
  return variant.plain[field] ?? null;
}

/** Never mix async Web Crypto into an IndexedDB transaction or emit secrets in errors. */
export async function prepareCredentialImport(
  items: Partial<CredentialVault>[], stored: CredentialVault[],
): Promise<Partial<CredentialVault>[]> {
  // Every stored variant per account: one label/account may hold several passwords.
  const byIdentity = new Map<string, Variant[]>();
  for (const row of stored) {
    const identity = credentialIdentity(row);
    const list = byIdentity.get(identity) ?? [];
    list.push({ row, plain: {} });
    byIdentity.set(identity, list);
  }
  const output: Partial<CredentialVault>[] = [];
  for (const [index, item] of items.entries()) {
    if (!item || typeof item !== "object" || !String(item.label ?? "").trim()) throw new Error(`Credential row ${index + 1} needs a label. Nothing was saved.`);
    const unmapped = unmappedSecretFields(item as Record<string, unknown>);
    if (unmapped.length) {
      throw new Error(`Credential row ${index + 1} has a secret in an unmapped field (${unmapped.map(key => `"${key}"`).join(", ")}). Map it to Password or API key. Nothing was saved.`);
    }
    const row = normalizeCredentialRecord({ ...item });
    const identity = credentialIdentity(row);
    const variants = byIdentity.get(identity) ?? [];
    // Plaintext of each supplied secret; ciphertext from another device must open here.
    const incoming: Partial<Record<SecretField, string>> = {};
    for (const field of SECRET_FIELDS) {
      const supplied = text(item[field]);
      if (!supplied) continue;
      const plaintext = await decryptOrNull(supplied);
      if (plaintext === null) throw new Error(`Credential row ${index + 1} cannot be decrypted on this device. Nothing was saved.`);
      incoming[field] = plaintext;
    }
    const supplied = SECRET_FIELDS.filter(field => incoming[field] !== undefined);

    // 1. A stored variant whose every supplied secret is the same: reuse its ciphertext.
    let match: Variant | undefined;
    for (const variant of variants) {
      let same = true;
      for (const field of supplied) if ((await plaintextOf(variant, field)) !== incoming[field]) { same = false; break; }
      if (same) { match = variant; break; }
    }
    if (match) {
      for (const field of supplied) row[field] = match.row[field] as string;
    } else {
      // 2. No readable variant matches: fill an unreadable one in place instead of adding a copy.
      let heal: Variant | undefined;
      for (const variant of variants) {
        let unreadable = false, compatible = true;
        for (const field of supplied) {
          const previous = await plaintextOf(variant, field);
          if (previous === null) unreadable = true;
          else if (previous && previous !== incoming[field]) { compatible = false; break; }
        }
        if (unreadable && compatible) { heal = variant; break; }
      }
      // 3. Otherwise a different secret under the same label/account is its own entry.
      for (const field of supplied) {
        const value = text(item[field]);
        row[field] = !heal && CIPHERTEXT.test(value) ? value : await encrypt(incoming[field]!);
      }
      if (heal?.row.id) (row as unknown as Record<string, unknown>)[HEAL_FIELD] = heal.row.id;
      const created: Variant = { row, plain: { ...incoming } };
      if (heal) { heal.row = { ...heal.row, ...Object.fromEntries(supplied.map(f => [f, row[f]])) }; heal.plain = { ...heal.plain, ...incoming }; }
      else { variants.push(created); byIdentity.set(identity, variants); }
    }
    output.push(row);
    // Yield between bounded batches so large pastes do not monopolize the UI.
    if (index % 8 === 7) await new Promise(resolve => setTimeout(resolve, 0));
  }
  return output;
}
