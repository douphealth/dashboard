import { beforeEach, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { decrypt, encrypt, setVaultSessionKey } from "../encryption";
import { normalizeCredentialRecord, prepareCredentialImport } from "../credentialImport";
import { compareCredentials, credentialMatchesSearch, loginUrl } from "../credentialView";
import { planDeduplicatedImport } from "../dedup";
import type { CredentialVault } from "../db";

beforeEach(() => {
  localStorage.clear();
  setVaultSessionKey("variant-test-key");
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
});

let counter = 0;
/** Prepare + plan exactly as dataStore.bulkAddItems does, then apply the plan to the stored set. */
async function importInto(stored: CredentialVault[], batch: Partial<CredentialVault>[]) {
  const prepared = await prepareCredentialImport(batch, stored);
  const plan = planDeduplicatedImport("credentials", stored, prepared, () => `row-${++counter}`);
  const byId = new Map(stored.map(row => [row.id, row]));
  for (const row of [...plan.creates, ...plan.updates]) byId.set(row.id, row);
  return [...byId.values()] as CredentialVault[];
}
const account = { label: "Hosting panel", service: "Panel", url: "https://panel.example.com", username: "me" };

describe("re-importing an account with several passwords (repeated labels)", () => {
  it("keeps two variants and stays at two on every re-import of the same batch", async () => {
    const batch = [{ ...account, password: "variant-one" }, { ...account, password: "variant-two" }];
    let stored: CredentialVault[] = [];
    const counts: number[] = [];
    for (let run = 0; run < 3; run++) { stored = await importInto(stored, batch); counts.push(stored.length); }
    expect(counts).toEqual([2, 2, 2]);
    const secrets = (await Promise.all(stored.map(row => decrypt(row.password)))).sort();
    expect(secrets).toEqual(["variant-one", "variant-two"]);
  });

  it("does not add a copy when variants arrive one row at a time", async () => {
    let stored: CredentialVault[] = [];
    const counts: number[] = [];
    for (const password of ["variant-one", "variant-two", "variant-one", "variant-two"]) {
      stored = await importInto(stored, [{ ...account, password }]);
      counts.push(stored.length);
    }
    expect(counts).toEqual([1, 2, 2, 2]);
  });

  it("reuses the stored ciphertext of the matching variant instead of re-encrypting", async () => {
    const stored = await importInto([], [{ ...account, password: "variant-one" }, { ...account, password: "variant-two" }]);
    const prepared = await prepareCredentialImport([{ ...account, password: "variant-two" }], stored);
    const plaintexts = await Promise.all(stored.map(row => decrypt(row.password)));
    const two = stored[plaintexts.indexOf("variant-two")];
    expect(prepared[0].password).toBe(two.password);
  });

  it("matches on every supplied secret, not just the password", async () => {
    let stored = await importInto([], [
      { ...account, password: "shared", apiKey: "key-a" },
      { ...account, password: "shared", apiKey: "key-b" },
    ]);
    expect(stored).toHaveLength(2);
    stored = await importInto(stored, [{ ...account, password: "shared", apiKey: "key-b" }]);
    expect(stored).toHaveLength(2);
  });

  it("collapses two identical rows in one batch into one entry", async () => {
    const stored = await importInto([], [{ ...account, password: "same" }, { ...account, password: "same", notes: "Enriched" }]);
    expect(stored).toHaveLength(1);
    expect(stored[0].notes).toBe("Enriched");
  });

  it("still heals an unreadable variant only when no readable variant matches", async () => {
    setVaultSessionKey("other-device");
    const unreadable = await encrypt("old");
    setVaultSessionKey("variant-test-key");
    const readable = await encrypt("readable");
    const stored = [
      { ...account, id: "a", password: readable, apiKey: "", notes: "", category: "General", createdAt: "" },
      { ...account, id: "b", password: unreadable, apiKey: "", notes: "", category: "General", createdAt: "" },
    ] as CredentialVault[];
    const sameAsReadable = await importInto(stored, [{ ...account, password: "readable" }]);
    expect(sameAsReadable).toHaveLength(2);
    expect(sameAsReadable.find(row => row.id === "b")?.password).toBe(unreadable);
    const healed = await importInto(stored, [{ ...account, password: "fresh" }]);
    expect(healed).toHaveLength(2);
    expect(await decrypt(healed.find(row => row.id === "b")!.password)).toBe("fresh");
    // The same row twice in one paste heals once and adds nothing.
    const twice = await importInto(stored, [{ ...account, password: "fresh" }, { ...account, password: "fresh", notes: "again" }]);
    expect(twice).toHaveLength(2);
    expect(twice.find(row => row.id === "b")?.notes).toBe("again");
  });
});

describe("credential rows with missing fields", () => {
  it("normalizes a label-only row into a complete record without touching its identity", () => {
    const row = normalizeCredentialRecord({ id: "x", label: "pre-vault" } as Partial<CredentialVault>);
    expect(row).toMatchObject({ id: "x", label: "pre-vault", service: "", url: "", username: "", password: "", apiKey: "", notes: "", category: "General", tags: [] });
  });

  it("search, sort and login links survive rows written without url, service or category", () => {
    const rows = [{ id: "1", label: "pre-vault" }, { id: "2", label: "Other", service: "Svc", url: "example.com", category: "Hosting" }] as unknown as CredentialVault[];
    expect(() => rows.filter(row => credentialMatchesSearch(row, "svc"))).not.toThrow();
    expect(rows.filter(row => credentialMatchesSearch(row, "svc")).map(row => row.id)).toEqual(["2"]);
    for (const mode of ["label", "service", "category", "newest"] as const) {
      expect(() => [...rows].sort((a, b) => compareCredentials(a, b, mode))).not.toThrow();
    }
    expect(loginUrl(undefined)).toBe("");
    expect(loginUrl(" example.com ")).toBe("https://example.com");
  });

  it("writes complete rows on import", async () => {
    const [row] = await prepareCredentialImport([{ label: "bare", password: "pw" }], []);
    expect(row).toMatchObject({ service: "", url: "", username: "", notes: "", category: "General", tags: [] });
  });
});

describe("secrets in fields the vault does not encrypt", () => {
  it("refuses an unmapped secret field without echoing its value and saves nothing", async () => {
    const attempt = prepareCredentialImport([
      { label: "ok", password: "pw" },
      { label: "extra", password: "pw-d", secret: "EXTRA-SECRET-D", token: "EXTRA-TOKEN-D", pin: "987654" } as Partial<CredentialVault>,
    ], []);
    const error = await attempt.catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/row 2/i);
    expect((error as Error).message).toMatch(/unmapped field/);
    expect((error as Error).message).toMatch(/Nothing was saved/);
    expect((error as Error).message).not.toMatch(/EXTRA-SECRET-D|EXTRA-TOKEN-D|987654/);
  });

  it("leaves harmless unknown metadata alone (not moved into notes)", async () => {
    const [row] = await prepareCredentialImport([{ label: "meta", password: "pw", updatedAt: "2026-11-01" } as Partial<CredentialVault>], []);
    expect((row as Record<string, unknown>).updatedAt).toBe("2026-11-01");
    expect(row.notes).toBe("");
  });
});
