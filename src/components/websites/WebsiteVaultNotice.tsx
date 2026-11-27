import { useEffect, useState } from "react";
import { LockKeyhole, ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { VAULT_KEYS_EVENT, unlockPrivateVault } from "@/lib/privateVault";
import { websiteSecretProtection, type SecretProtection } from "@/lib/recordSecrets";

/**
 * Says how website passwords are stored on this device, in the edit form itself. When the
 * vault exists but this tab is locked, it can be unlocked here so the form is not lost.
 */
export default function WebsiteVaultNotice() {
  const [protection, setProtection] = useState<SecretProtection>(() => websiteSecretProtection());
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const refresh = () => setProtection(websiteSecretProtection());
    window.addEventListener(VAULT_KEYS_EVENT, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener(VAULT_KEYS_EVENT, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  if (protection === "encrypted") {
    return (
      <p className="pf-note mt-2 inline-flex items-center gap-1.5" data-testid="website-vault-notice">
        <ShieldCheck size={12} className="text-success" aria-hidden />
        Passwords are encrypted with your private vault before they are saved or synced.
      </p>
    );
  }
  if (protection === "no-vault") {
    return (
      <p className="pf-note mt-2 inline-flex items-start gap-1.5" role="status" data-testid="website-vault-notice">
        <ShieldAlert size={12} className="mt-0.5 shrink-0 text-warning" aria-hidden />
        Not encrypted: passwords are saved as typed and synced with your account. Protect your private
        vault in Credentials to encrypt website passwords.
      </p>
    );
  }

  async function unlock() {
    if (busy || !passphrase) return;
    setBusy(true);
    setError("");
    try {
      await unlockPrivateVault(passphrase);
      setPassphrase("");
      setProtection(websiteSecretProtection());
    } catch (e) {
      setError(e instanceof Error ? e.message : "The vault could not be unlocked.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3" data-testid="website-vault-notice">
      <p className="inline-flex items-center gap-1.5 text-sm">
        <LockKeyhole size={13} aria-hidden /> Your private vault is locked. Unlock it to save or change
        website passwords; other fields save as usual.
      </p>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <input
          aria-label="Master passphrase for website passwords"
          type="password"
          autoComplete="current-password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void unlock();
            }
          }}
          className="h-10 w-full rounded-md border border-input bg-background px-3"
        />
        <Button type="button" variant="outline" disabled={busy || !passphrase} onClick={() => void unlock()}>
          {busy ? "Unlocking…" : "Unlock vault"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
