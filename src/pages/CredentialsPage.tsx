import BulkIntakeModal from "@/components/BulkIntakeModal";
import { Button } from "@/components/ui/button";
import {
  useCredentials,
  useAddItem,
  useUpdateItem,
  useDeleteItem,
  useDuplicateItem,
  useBulkAddItems,
  useBulkPatch,
  useBulkDeleteItems,
} from "@/hooks/useTableData";
import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import {
  Plus,
  Search,
  Edit2,
  Trash2,
  Eye,
  EyeOff,
  Copy,
  ExternalLink,
  Shield,
  Lock,
  Unlock,
  KeyRound,
  User,
  CheckSquare,
  Rows3,
  LayoutGrid,
  List,
  ChevronsUpDown,
  Upload,
  X,
  FileSpreadsheet,
  WandSparkles,
  CheckCircle2,
} from "lucide-react";
import EmptyState from "@/components/EmptyState";
import FormModal, {
  FormField,
  FormInput,
  FormTextarea,
  FormSelect,
} from "@/components/FormModal";
import type { CredentialVault } from "@/lib/db";
import { toast } from "sonner";
import { encrypt, decryptOrNull, vaultSessionActive } from "@/lib/encryption";
import { VAULT_KEYS_EVENT, otherDeviceKeyCount } from "@/lib/privateVault";
import { VAULT_UNREADABLE_EVENT } from "@/components/PrivateVaultGate";
import { useBulkActions } from "@/hooks/useBulkActions";
import BulkActionBar from "@/components/BulkActionBar";
import ConfirmDialog from "@/components/ConfirmDialog";
import { todayISO } from "@/lib/overdue";
import {
  parseCredentialBatch,
  type CredentialDraft,
  type CredentialBatchParseResult,
} from "@/lib/credentialBulk";
import { normalizeCredentialRecord } from "@/lib/credentialImport";
import { compareCredentials, credentialMatchesSearch, loginUrl } from "@/lib/credentialView";

const CATEGORIES = [
  "General",
  "Infrastructure",
  "Hosting",
  "Development",
  "Payments",
  "Social",
  "Email",
  "Analytics",
  "AI Tools",
  "Security",
  "Other",
];

const emptyForm: Omit<CredentialVault, "id"> = {
  label: "",
  service: "",
  url: "",
  username: "",
  password: "",
  apiKey: "",
  notes: "",
  category: "General",
  createdAt: todayISO(),
};

const categoryColors: Record<string, string> = {
  Infrastructure: "text-blue-500 bg-blue-500/10",
  Hosting: "text-violet-500 bg-violet-500/10",
  Development: "text-emerald-500 bg-emerald-500/10",
  Payments: "text-amber-500 bg-amber-500/10",
  Social: "text-pink-500 bg-pink-500/10",
  Email: "text-cyan-500 bg-cyan-500/10",
  Analytics: "text-orange-500 bg-orange-500/10",
  "AI Tools": "text-purple-500 bg-purple-500/10",
  Security: "text-red-500 bg-red-500/10",
  General: "text-zinc-500 bg-zinc-500/10",
  Other: "text-zinc-500 bg-zinc-500/10",
};

type SortMode = "label" | "service" | "category" | "newest";
type ViewMode = "cards" | "compact";

async function copyText(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${label} copied`);
  } catch {
    toast.error(`Could not copy ${label.toLowerCase()}`);
  }
}


function MaskedField({
  value,
  label,
  isVisible,
  onReveal,
  onCopy,
  isMasterLocked,
  decryptedValue,
}: {
  value: string;
  label: string;
  isVisible: boolean;
  onReveal: () => void;
  onCopy: () => void;
  isMasterLocked: boolean;
  decryptedValue?: string;
}) {
  if (!value) return null;
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="w-16 shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <span className="flex-1 truncate font-mono text-[11px] text-foreground">
          {isVisible && !isMasterLocked ? decryptedValue ?? "Unavailable" : "••••••••"}
        </span>
        <button
          type="button"
          onClick={onReveal}
          className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          aria-label={isVisible ? `Hide ${label}` : `Reveal ${label}`}
        >
          {isVisible && !isMasterLocked ? <EyeOff size={12} /> : <Eye size={12} />}
        </button>
        <button
          type="button"
          onClick={onCopy}
          className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          aria-label={`Copy ${label}`}
        >
          <Copy size={12} />
        </button>
      </div>
    </div>
  );
}

function BulkAddModal({ open, onClose, onImport }: {
  open: boolean; onClose: () => void; onImport: (items: CredentialDraft[]) => Promise<void>;
}) {
  return <BulkIntakeModal mode="credentials" open={open} onClose={onClose} onImport={rows => onImport(rows as unknown as CredentialDraft[])} />;
}

export default function CredentialsPage() {
  const storedCredentials = useCredentials();
  // A synced or restored row may lack fields; fill them for display only (stored rows stay as they are).
  const credentials = useMemo(() => storedCredentials.map(normalizeCredentialRecord), [storedCredentials]);
  const addItem = useAddItem();
  const updateItem = useUpdateItem();
  const deleteItem = useDeleteItem();
  const duplicateItem = useDuplicateItem();
  const bulkAddItems = useBulkAddItems();
  const bulkPatch = useBulkPatch();
  const bulkDeleteItems = useBulkDeleteItems();

  const [search, setSearch] = useState("");
  const [filterCategory, setFilterCategory] = useState("all");
  const [sortMode, setSortMode] = useState<SortMode>("label");
  const [viewMode, setViewMode] = useState<ViewMode>("cards");
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [modalOpen, setModalOpen] = useState(false);
  const [bulkAddOpen, setBulkAddOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<Omit<CredentialVault, "id">>(emptyForm);
  const [masterLocked, setMasterLocked] = useState(false);
  const [decryptedCache, setDecryptedCache] = useState<
    Record<string, { password?: string; apiKey?: string }>
  >({});
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [pendingBulkDelete, setPendingBulkDelete] = useState(false);
  const [page, setPage] = useState(0);
  const [failedFields, setFailedFields] = useState<Set<string>>(new Set());
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkService, setBulkService] = useState("");
  const [bulkTags, setBulkTags] = useState("");
  const [saving, setSaving] = useState(false);
  const [unreadableIds, setUnreadableIds] = useState<Set<string>>(new Set());
  const [onlyUnreadable, setOnlyUnreadable] = useState(false);
  const bulk = useBulkActions<CredentialVault>();
  useEffect(() => { setPage(0); }, [search, filterCategory, sortMode]);

  const categories = useMemo(
    () => ["all", ...Array.from(new Set(credentials.map((credential) => credential.category))).sort()],
    [credentials],
  );

  const filtered = useMemo(() => {
    const result = credentials.filter((credential) => {
      const matchSearch = credentialMatchesSearch(credential, search);
      const matchCategory =
        filterCategory === "all" || credential.category === filterCategory;
      return matchSearch && matchCategory && (!onlyUnreadable || unreadableIds.has(credential.id));
    });

    return [...result].sort((a, b) => compareCredentials(a, b, sortMode));
  }, [credentials, filterCategory, search, sortMode, onlyUnreadable, unreadableIds]);

  const secretCount = useMemo(
    () => credentials.filter((credential) => credential.password || credential.apiKey).length,
    [credentials],
  );

  const lockVault = useCallback(() => {
    setMasterLocked(true);
    setRevealed(new Set());
    setDecryptedCache({});
  }, []);

  const toggleVault = () => {
    if (masterLocked) {
      setMasterLocked(false);
      toast.success("Secret actions enabled");
    } else {
      lockVault();
    }
  };

  // Find every saved secret this device cannot open, so the page can say exactly how many and how to fix them.
  const [sharedDevices, setSharedDevices] = useState(0);
  const [keysVersion, setKeysVersion] = useState(0);
  useEffect(() => {
    if (masterLocked || !vaultSessionActive()) return;
    let alive = true;
    void (async () => {
      const bad = new Set<string>();
      for (const [index, credential] of credentials.entries()) {
        for (const value of [credential.password, credential.apiKey]) {
          // Only the fast current format is scanned; older formats are checked when opened.
          if (value?.startsWith("mcenc:v3:") && (await decryptOrNull(value)) === null) { bad.add(credential.id); break; }
        }
        if (index % 50 === 49) await new Promise(resolve => setTimeout(resolve, 0));
        if (!alive) return;
      }
      setUnreadableIds(bad);
      setSharedDevices(await otherDeviceKeyCount());
    })();
    return () => { alive = false; };
  }, [credentials, masterLocked, keysVersion]);
  useEffect(() => { if (!unreadableIds.size) setOnlyUnreadable(false); }, [unreadableIds]);

  // New keys (synced from another device) make earlier "Unavailable" values readable.
  useEffect(() => {
    const retry = () => { setDecryptedCache({}); setKeysVersion(v => v + 1); };
    window.addEventListener(VAULT_KEYS_EVENT, retry);
    return () => window.removeEventListener(VAULT_KEYS_EVENT, retry);
  }, []);

  const ensureDecrypted = async (credential: CredentialVault) => {
    if (decryptedCache[credential.id]) return decryptedCache[credential.id];
    const [password, apiKey] = await Promise.all([
      credential.password ? decryptOrNull(credential.password) : Promise.resolve(""),
      credential.apiKey ? decryptOrNull(credential.apiKey) : Promise.resolve(""),
    ]);
    const values = {
      password: password ?? undefined,
      apiKey: apiKey ?? undefined,
    };
    setDecryptedCache((previous) => ({ ...previous, [credential.id]: values }));
    return values;
  };

  const toggleReveal = async (credential: CredentialVault) => {
    if (masterLocked) {
      toast.error("Unlock the vault first");
      return;
    }
    if (!revealed.has(credential.id)) {
      const values = await ensureDecrypted(credential);
      if (
        (credential.password && values.password === undefined) ||
        (credential.apiKey && values.apiKey === undefined)
      ) {
        window.dispatchEvent(new Event(VAULT_UNREADABLE_EVENT));
        toast.error("This password can't be opened on this device", { description: "The box at the top of Credentials shows the two ways to fix it." });
      }
    }
    setRevealed((previous) => {
      const next = new Set(previous);
      if (next.has(credential.id)) next.delete(credential.id);
      else next.add(credential.id);
      return next;
    });
  };

  const copySecret = async (
    credential: CredentialVault,
    field: "password" | "apiKey",
    label: string,
  ) => {
    if (masterLocked) {
      toast.error("Unlock the vault first");
      return;
    }
    const values = await ensureDecrypted(credential);
    const decrypted = values[field];
    if (!decrypted) {
      if (field === "password" ? credential.password : credential.apiKey) window.dispatchEvent(new Event(VAULT_UNREADABLE_EVENT));
      toast.error(`${label} can't be opened on this device`, { description: "The box at the top of Credentials shows the two ways to fix it." });
      return;
    }
    await copyText(decrypted, label);
  };

  const openAdd = () => {
    setEditId(null);
    setFailedFields(new Set());
    setForm({ ...emptyForm, createdAt: todayISO() });
    setModalOpen(true);
  };

  const openEdit = async (credential: CredentialVault) => {
    if (masterLocked) { toast.error("Unlock secrets before editing"); return; }
    setEditId(credential.id);
    const { id, ...rest } = credential;
    const [password, apiKey] = await Promise.all([
      rest.password ? decryptOrNull(rest.password) : Promise.resolve(""),
      rest.apiKey ? decryptOrNull(rest.apiKey) : Promise.resolve(""),
    ]);
    if (password === null || apiKey === null) {
      toast.error(
        "Some secrets could not be decrypted. Those fields will stay unchanged unless replaced.",
      );
    }
    setFailedFields(new Set([...(password === null ? ["password"] : []), ...(apiKey === null ? ["apiKey"] : [])]));
    setForm({
      ...rest,
      password: password ?? "",
      apiKey: apiKey ?? "",
    });
    setModalOpen(true);
  };

  const saveForm = async () => {
    if (saving) return;
    if (!form.label.trim()) {
      toast.error("Label is required");
      return;
    }

    setSaving(true);
    try {
      const original = credentials.find(row => row.id === editId);
      const password = form.password ? await encrypt(form.password) : failedFields.has("password") ? original?.password || "" : "";
      const apiKey = form.apiKey ? await encrypt(form.apiKey) : failedFields.has("apiKey") ? original?.apiKey || "" : "";
      const encrypted = { ...form, password, apiKey };

      if (editId) {
        await updateItem<CredentialVault>("credentials", editId, encrypted);
        setDecryptedCache((previous) => {
          const next = { ...previous };
          delete next[editId];
          return next;
        });
        toast.success("Credential updated");
      } else {
        await addItem<CredentialVault>("credentials", encrypted);
        toast.success("Credential added");
      }
      setModalOpen(false);
      setForm({ ...emptyForm });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Credential encryption failed");
    } finally { setSaving(false); }
  };

  const importCredentials = async (items: CredentialDraft[]) => {
    const result = await bulkAddItems<CredentialVault>("credentials", items);
    toast.success("Credentials saved securely", {
      description: `${result.created} added; ${result.updated} enriched; ${result.skipped} unchanged/combined.`,
    });
  };

  const confirmDeleteSingle = useCallback(async () => {
    if (!pendingDeleteId) return;
    await deleteItem("credentials", pendingDeleteId);
    toast.success("Credential deleted");
    setPendingDeleteId(null);
  }, [pendingDeleteId, deleteItem]);

  const confirmBulkDelete = useCallback(async () => {
    const ids = [...bulk.selectedIds];
    if (!ids.length) return;
    await bulkDeleteItems("credentials", ids);
    toast.success(`${ids.length} credentials deleted`);
    bulk.clearSelection();
    setPendingBulkDelete(false);
  }, [bulk, bulkDeleteItems]);

  const bulkUpdateCategory = useCallback(
    async (category: string) => {
      const ids = [...bulk.selectedIds];
      if (!ids.length) return;
      await bulkPatch("credentials", ids, { category });
      toast.success(`${ids.length} credentials moved to ${category}`);
      bulk.clearSelection();
    },
    [bulk, bulkPatch],
  );

  const handleDuplicate = async (id: string) => {
    await duplicateItem("credentials", id);
    toast.success("Credential duplicated");
  };

  const uf = <K extends keyof typeof form>(field: K, value: (typeof form)[K]) =>
    setForm((current) => ({ ...current, [field]: value }));

  return (
    <div className="space-y-4 sm:space-y-5">
      <section className="overflow-hidden rounded-3xl border border-border/50 bg-card shadow-[0_24px_80px_-60px_hsl(var(--foreground)/0.45)]">
        <div className="relative overflow-hidden bg-gradient-to-br from-primary/10 via-card to-violet-500/5 p-5 sm:p-6">
          <div className="absolute -right-16 -top-16 h-48 w-48 rounded-full bg-primary/10 blur-3xl" />
          <div className="relative flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div>
              <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.17em] text-primary">
                <KeyRound size={14} />
                Credential workspace
              </div>
              <h1 className="mt-2 text-2xl font-black text-foreground sm:text-3xl">
                Credentials
              </h1>
              <p className="mt-2 max-w-2xl text-xs leading-relaxed text-muted-foreground sm:text-sm">
                {credentials.length} records · {secretCount} with password or key fields
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={toggleVault}
                className={`inline-flex min-h-10 items-center gap-2 rounded-xl px-3.5 text-xs font-bold transition ${
                  masterLocked
                    ? "bg-amber-500/10 text-amber-600 hover:bg-amber-500/15 dark:text-amber-400"
                    : "bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/15 dark:text-emerald-400"
                }`}
              >
                {masterLocked ? <Lock size={14} /> : <Unlock size={14} />}
                {masterLocked ? "Enable secrets" : "Hide secrets"}
              </button>
              <button
                type="button"
                onClick={() => setBulkAddOpen(true)}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-primary/20 bg-primary/8 px-3.5 text-xs font-bold text-primary hover:bg-primary/12"
              >
                <FileSpreadsheet size={14} />
                Bulk add
              </button>
              <button
                type="button"
                onClick={openAdd}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-primary px-3.5 text-xs font-bold text-primary-foreground shadow-lg shadow-primary/15"
              >
                <Plus size={14} />
                Add credential
              </button>
            </div>
          </div>
        </div>

        <div className="hidden gap-2 border-t border-border/40 p-3 sm:grid-cols-3 sm:p-4">
          <div className="rounded-2xl border border-border/40 bg-secondary/20 p-3">
            <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
              Find fast
            </p>
            <p className="mt-1 text-xs font-semibold text-foreground">
              Search labels, services, usernames, URLs, notes and tags
            </p>
          </div>
          <div className="rounded-2xl border border-border/40 bg-secondary/20 p-3">
            <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
              Use fast
            </p>
            <p className="mt-1 text-xs font-semibold text-foreground">
              Open login, copy username, reveal/copy secret without opening edit
            </p>
          </div>
          <div className="rounded-2xl border border-border/40 bg-secondary/20 p-3">
            <p className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
              Maintain fast
            </p>
            <p className="mt-1 text-xs font-semibold text-foreground">
              Multi-select, recategorize, duplicate or delete in bulk
            </p>
          </div>
        </div>
      </section>

      {bulk.bulkMode && (
        <>
        <BulkActionBar
          selectedCount={bulk.selectedCount}
          totalCount={filtered.length}
          onSelectAll={() => bulk.selectAll(filtered)}
          allSelected={bulk.selectedCount === filtered.length && filtered.length > 0}
          onDelete={() => {
            if (bulk.selectedCount) setPendingBulkDelete(true);
          }}
          dropdowns={[
            {
              label: "Move to category…",
              onSelect: bulkUpdateCategory,
              options: CATEGORIES.map((category) => ({ value: category, label: category })),
            },
          ]}
        />
        <Button variant="outline" disabled={!bulk.selectedCount} onClick={() => { setBulkService(""); setBulkTags(""); setBulkEditOpen(true); }}><Edit2 />Edit {bulk.selectedCount} selected</Button>
        </>
      )}

      {unreadableIds.size > 0 && !masterLocked && (
        <section role="status" className="space-y-3 rounded-2xl border border-warning/40 bg-warning/10 p-4">
          <div>
            <p className="text-sm font-bold text-foreground">
              {unreadableIds.size} {unreadableIds.size === 1 ? "password" : "passwords"} can't be opened on this device
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Your master passphrase is fine. These were saved on a device whose key hasn't reached this one, so no passphrase typed here can open them. Nothing is deleted.
            </p>
          </div>
          <ol className="space-y-2 text-sm text-foreground">
            <li><span className="font-bold">Fix 1 — fastest if you still have the list:</span> click <span className="font-semibold">Paste list again</span> and paste the same rows. The missing passwords are filled into these same entries, with no duplicates.</li>
            <li><span className="font-bold">Fix 2:</span> on the device where you added them, open Mission Control at this same web address, go to Credentials and unlock it. Within a minute they open here by themselves.{sharedDevices === 0 ? " Right now no other device has shared its key yet." : ""}</li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setBulkAddOpen(true)}>Paste list again</Button>
            <Button variant="outline" onClick={() => setOnlyUnreadable(v => !v)}>{onlyUnreadable ? "Show all entries" : `Show only these ${unreadableIds.size}`}</Button>
          </div>
        </section>
      )}

      <div className="rounded-2xl border border-border/50 bg-card p-3">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <div className="flex min-h-10 flex-1 items-center gap-2 rounded-xl bg-secondary/60 px-3">
            <Search size={14} className="shrink-0 text-muted-foreground" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search service, username, URL, tag, note…"
              className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="rounded-lg p-1 text-muted-foreground hover:bg-background"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto">
            <select
              value={sortMode}
              onChange={(event) => setSortMode(event.target.value as SortMode)}
              className="min-h-10 rounded-xl border border-border/40 bg-secondary/50 px-3 text-xs font-semibold text-foreground outline-none"
              aria-label="Sort credentials"
            >
              <option value="label">A–Z</option>
              <option value="service">Service</option>
              <option value="category">Category</option>
              <option value="newest">Newest</option>
            </select>

            <div className="flex rounded-xl border border-border/40 bg-secondary/40 p-1">
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                className={`rounded-lg p-2 ${viewMode === "cards" ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
                title="Card view"
              >
                <LayoutGrid size={14} />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("compact")}
                className={`rounded-lg p-2 ${viewMode === "compact" ? "bg-card text-primary shadow-sm" : "text-muted-foreground"}`}
                title="Compact view"
              >
                <List size={14} />
              </button>
            </div>

            <button
              type="button"
              onClick={bulk.toggleBulkMode}
              className={`inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 text-xs font-bold ${
                bulk.bulkMode
                  ? "border-destructive/30 bg-destructive/8 text-destructive"
                  : "border-border/40 bg-secondary/40 text-muted-foreground hover:text-foreground"
              }`}
            >
              <CheckSquare size={14} />
              {bulk.bulkMode ? "Exit bulk" : "Select"}
            </button>
          </div>
        </div>

        <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
          {categories.map((category) => (
            <button
              key={category}
              type="button"
              onClick={() => setFilterCategory(category)}
              className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold capitalize transition ${
                filterCategory === category
                  ? "bg-primary/10 text-primary"
                  : "bg-secondary/60 text-muted-foreground hover:text-foreground"
              }`}
            >
              {category}
            </button>
          ))}
        </div>
      </div>

      {masterLocked && !bulk.bulkMode && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/20 bg-amber-500/5 p-3 sm:p-4">
          <Shield size={16} className="mt-0.5 shrink-0 text-amber-500" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-amber-600 dark:text-amber-400">
              Secrets are hidden
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Unlock only when you need to reveal or copy a password/API key. Usernames and URLs
              remain easy to find without exposing secrets.
            </p>
          </div>
        </div>
      )}

      <div
        className={
          viewMode === "cards"
            ? "grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
            : "space-y-2"
        }
      >
        {filtered.slice(page * 50, (page + 1) * 50).map((credential) => {
          const isRevealed = revealed.has(credential.id);
          const categoryColor =
            categoryColors[credential.category] || categoryColors.General;
          const openUrl = loginUrl(credential.url);

          return (
            <article
              key={credential.id}
              onClick={bulk.bulkMode ? () => bulk.toggleSelect(credential.id) : undefined}
              className={`group rounded-2xl border bg-card transition-all ${
                viewMode === "cards" ? "p-4" : "p-3"
              } ${
                bulk.isSelected(credential.id)
                  ? "border-primary/50 ring-2 ring-primary/10"
                  : "border-border/50 hover:border-primary/20 hover:shadow-md"
              } ${bulk.bulkMode ? "cursor-pointer" : ""}`}
            >
              <div className={viewMode === "compact" ? "flex items-center gap-3" : "space-y-3"}>
                <div className={`flex min-w-0 items-start justify-between gap-3 ${viewMode === "compact" ? "flex-1" : ""}`}>
                  <div className="flex min-w-0 items-center gap-2.5">
                    {bulk.bulkMode && (
                      <div className="shrink-0">
                        {bulk.isSelected(credential.id) ? (
                          <CheckSquare size={16} className="text-primary" />
                        ) : (
                          <div className="h-4 w-4 rounded border border-muted-foreground/30" />
                        )}
                      </div>
                    )}
                    <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-black ${categoryColor}`}>
                      {credential.label.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-foreground">{credential.label}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {credential.service || credential.category}
                        {credential.username ? ` · ${credential.username}` : ""}
                      </p>
                    </div>
                  </div>

                  {!bulk.bulkMode && viewMode === "cards" && (
                    <button
                      type="button"
                      onClick={() => void openEdit(credential)}
                      className="rounded-lg p-2 text-muted-foreground hover:bg-secondary hover:text-foreground"
                      title="Edit credential"
                    >
                      <Edit2 size={14} />
                    </button>
                  )}
                </div>

                {viewMode === "cards" && (
                  <>
                    <div className="space-y-1.5 rounded-xl bg-secondary/35 p-3">
                      {credential.username && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex w-16 shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                            <User size={9} /> User
                          </span>
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <span className="flex-1 truncate font-mono text-[11px] text-foreground">
                              {credential.username}
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyText(credential.username, "Username")}
                              className="rounded-lg p-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
                            >
                              <Copy size={12} />
                            </button>
                          </div>
                        </div>
                      )}
                      {credential.password && (
                        <MaskedField
                          value={credential.password}
                          decryptedValue={decryptedCache[credential.id]?.password}
                          label="Password"
                          isVisible={isRevealed}
                          onReveal={() => void toggleReveal(credential)}
                          onCopy={() => void copySecret(credential, "password", "Password")}
                          isMasterLocked={masterLocked}
                        />
                      )}
                      {!credential.password && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="w-16 shrink-0 text-[11px] text-muted-foreground">Password</span>
                          <span className="flex-1 truncate text-[11px] italic text-muted-foreground">Not saved</span>
                          <button
                            type="button"
                            onClick={() => void openEdit(credential)}
                            className="shrink-0 rounded-lg bg-primary/10 px-2 py-1 text-[10px] font-bold text-primary hover:bg-primary/15"
                          >
                            Add password
                          </button>
                        </div>
                      )}
                      {credential.apiKey && (
                        <MaskedField
                          value={credential.apiKey}
                          decryptedValue={decryptedCache[credential.id]?.apiKey}
                          label="API key"
                          isVisible={isRevealed}
                          onReveal={() => void toggleReveal(credential)}
                          onCopy={() => void copySecret(credential, "apiKey", "API key")}
                          isMasterLocked={masterLocked}
                        />
                      )}
                    </div>

                    {credential.notes && (
                      <div className="flex items-start gap-1">
                        <p className="line-clamp-3 flex-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
                          {credential.notes}
                        </p>
                        <button
                          type="button"
                          onClick={() => void copyText(credential.notes, "Notes")}
                          className="shrink-0 rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                          aria-label="Copy notes"
                          title="Copy notes"
                        >
                          <Copy size={12} />
                        </button>
                      </div>
                    )}
                  </>
                )}

                {!bulk.bulkMode && (
                  <div className={`flex items-center gap-1.5 ${viewMode === "cards" ? "border-t border-border/30 pt-2" : "shrink-0"}`}>
                    {openUrl && (
                      <a
                        href={openUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-primary/8 px-2.5 text-[10px] font-bold text-primary hover:bg-primary/12"
                        title="Open login"
                      >
                        <ExternalLink size={11} />
                        <span className={viewMode === "compact" ? "hidden sm:inline" : ""}>Open</span>
                      </a>
                    )}
                    {credential.username && (
                      <button
                        type="button"
                        onClick={() => void copyText(credential.username, "Username")}
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-[10px] font-bold text-muted-foreground hover:text-foreground"
                        title="Copy username"
                      >
                        <Copy size={11} />
                        <span className={viewMode === "compact" ? "hidden sm:inline" : ""}>User</span>
                      </button>
                    )}
                    {credential.password && (
                      <button
                        type="button"
                        onClick={() => void copySecret(credential, "password", "Password")}
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-[10px] font-bold text-muted-foreground hover:text-foreground"
                        title="Copy password"
                      >
                        <KeyRound size={11} />
                        <span className={viewMode === "compact" ? "hidden sm:inline" : ""}>Pass</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void openEdit(credential)}
                      className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-[10px] font-bold text-muted-foreground hover:text-foreground"
                      title="Edit"
                    >
                      <Edit2 size={11} />
                      <span className={viewMode === "compact" ? "hidden sm:inline" : ""}>Edit</span>
                    </button>

                    {viewMode === "cards" && (
                      <div className="ml-auto flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleDuplicate(credential.id)}
                          className="rounded-lg p-1.5 text-muted-foreground hover:bg-blue-500/10 hover:text-blue-500"
                          title="Duplicate"
                        >
                          <Copy size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteId(credential.id)}
                          className="rounded-lg p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          title="Delete"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {viewMode === "cards" && (
                <div className="mt-3 flex items-center justify-between">
                  <span className={`rounded-full px-2 py-1 text-[9px] font-bold ${categoryColor}`}>
                    {credential.category}
                  </span>
                  <span className="text-[9px] text-muted-foreground">{credential.createdAt}</span>
                </div>
              )}
            </article>
          );
        })}
      </div>

      {filtered.length > 50 && <nav aria-label="Credential pages" className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2"><Button variant="outline" disabled={!page} onClick={() => setPage(p => p - 1)}>Previous</Button><span className="text-center text-xs text-muted-foreground">{page * 50 + 1}–{Math.min((page + 1) * 50, filtered.length)} / {filtered.length}</span><Button variant="outline" disabled={(page + 1) * 50 >= filtered.length} onClick={() => setPage(p => p + 1)}>Next</Button></nav>}

      {filtered.length === 0 && (
        <EmptyState
          icon={KeyRound}
          tone="amber"
          title={search || filterCategory !== "all" ? "No credentials match" : "Your vault is empty"}
          description={
            search || filterCategory !== "all"
              ? "Clear the search or category filter."
              : "Add one credential or paste many at once."
          }
          action={
            !search && filterCategory === "all" ? (
              <>
                <button
                  type="button"
                  onClick={openAdd}
                  className="rounded-xl bg-secondary px-4 py-2 text-xs font-bold text-foreground"
                >
                  Add one
                </button>
                <button
                  type="button"
                  onClick={() => setBulkAddOpen(true)}
                  className="rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground"
                >
                  Bulk add
                </button>
              </>
            ) : undefined
          }
        />
      )}

      <FormModal
        open={modalOpen}
        onClose={() => { setModalOpen(false); setForm({ ...emptyForm }); }}
        title={editId ? "Edit Credential" : "Add Credential"}
        onSubmit={saveForm}
        submitLabel={saving ? "Saving…" : editId ? "Save changes" : "Add credential"}
        size="lg"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Label *">
            <FormInput
              value={form.label}
              onChange={(value) => uf("label", value)}
              placeholder="Cloudflare — Main"
            />
          </FormField>
          <FormField label="Service">
            <FormInput
              value={form.service}
              onChange={(value) => uf("service", value)}
              placeholder="Cloudflare, GitHub, Stripe…"
            />
          </FormField>
        </div>

        <div className="grid gap-4 sm:grid-cols-[1.4fr_.6fr]">
          <FormField label="Login URL">
            <FormInput
              value={form.url}
              onChange={(value) => uf("url", value)}
              placeholder="https://login.service.com"
            />
          </FormField>
          <FormField label="Category">
            <FormSelect
              value={form.category}
              onChange={(value) => uf("category", value)}
              options={CATEGORIES.map((category) => ({ value: category, label: category }))}
            />
          </FormField>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Username / Email">
            <FormInput
              value={form.username}
              onChange={(value) => uf("username", value)}
              placeholder="admin@example.com"
            />
          </FormField>
          <FormField label="Password">
            <FormInput
              value={form.password}
              onChange={(value) => uf("password", value)}
              type="password"
              placeholder="••••••••"
            />
          </FormField>
        </div>

        <FormField label="API Key / Token">
          <FormInput
            value={form.apiKey}
            onChange={(value) => uf("apiKey", value)}
            type="password"
            placeholder="sk_live_…"
          />
        </FormField>

        <FormField label="Notes">
          <FormTextarea
            value={form.notes}
            onChange={(value) => uf("notes", value)}
            placeholder="2FA details, account context, recovery information…"
            rows={3}
          />
        </FormField>

        <div className="flex items-center gap-2 rounded-xl bg-secondary/50 p-3 text-xs text-muted-foreground">
          <Shield size={12} className="shrink-0 text-emerald-500" />
          Passwords and API keys are encrypted with AES-256-GCM before storage.
        </div>
      </FormModal>

      <BulkAddModal
        open={bulkAddOpen}
        onClose={() => setBulkAddOpen(false)}
        onImport={importCredentials}
      />

      <FormModal open={bulkEditOpen} onClose={() => setBulkEditOpen(false)} title={`Edit ${bulk.selectedCount} credentials`} onSubmit={async () => {
        const changes: Record<string, unknown> = {};
        if (bulkService.trim()) changes.service = bulkService.trim();
        if (bulkTags.trim()) changes.tags = [...new Set(bulkTags.split(",").map(tag => tag.trim()).filter(Boolean))];
        if (!Object.keys(changes).length) { toast.error("Enter a service or tags; empty fields are kept unchanged."); return; }
        try { await bulkPatch("credentials", [...bulk.selectedIds], changes); setBulkEditOpen(false); bulk.clearSelection(); toast.success("Selected credentials updated"); }
        catch { toast.error("Bulk changes could not be saved."); }
      }}><FormField label="Service — leave blank to keep"><FormInput value={bulkService} onChange={setBulkService} /></FormField><FormField label="Replace tags — comma separated"><FormInput value={bulkTags} onChange={setBulkTags} /></FormField><p className="text-xs text-muted-foreground">Passwords and keys are never changed by this bulk edit. Categories can be changed using the category menu.</p></FormModal>

      <ConfirmDialog
        open={pendingBulkDelete || pendingDeleteId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDeleteId(null);
            setPendingBulkDelete(false);
          }
        }}
        title={
          pendingBulkDelete
            ? `Delete ${bulk.selectedCount} Credential(s)`
            : "Delete Credential"
        }
        description={
          pendingBulkDelete
            ? `This will permanently remove ${bulk.selectedCount} credentials.`
            : "This credential will be permanently removed."
        }
        onConfirm={pendingBulkDelete ? confirmBulkDelete : confirmDeleteSingle}
      />
    </div>
  );
}
