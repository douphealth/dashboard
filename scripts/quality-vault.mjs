// Shared by the isolated browser checks: the Credentials workspace sits behind the
// private vault gate, so a fresh test browser protects (or unlocks) it with a synthetic
// passphrase before using the page. Synthetic test data only.
export const QUALITY_PASSPHRASE = 'synthetic quality passphrase';

export async function ensureVaultUnlocked(page) {
  // An already-unlocked tab shows the gate's form for one frame before switching view,
  // so ask the app first instead of reacting to the form.
  const active = await page.evaluate(async () => (await import('/src/lib/encryption.ts')).vaultSessionActive());
  const gate = page.getByRole('heading', { name: /^(Protect|Unlock) your private vault$/ });
  const unlocked = page.getByText('Private vault unlocked', { exact: true });
  if (active) { await unlocked.waitFor(); return 'already-unlocked'; }
  await gate.waitFor();
  const creating = (await gate.innerText()).startsWith('Protect');
  await page.getByLabel('Master passphrase', { exact: true }).fill(QUALITY_PASSPHRASE);
  if (creating) await page.getByLabel('Confirm passphrase', { exact: true }).fill(QUALITY_PASSPHRASE);
  await page.getByRole('button', { name: creating ? 'Protect vault' : 'Unlock vault', exact: true }).click();
  await unlocked.waitFor();
  return creating ? 'protected' : 'unlocked';
}

/** GitHub annotation for a failed check, so failures show on the commit without opening logs. */
export function annotateFailure(name, error) {
  if (!process.env.GITHUB_ACTIONS) return;
  const first = String(error?.message || error).split('\n')[0].slice(0, 300);
  const clean = value => value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`::error title=${clean(name).replace(/[:,]/g, ' ')}::${clean(first)}`);
}
