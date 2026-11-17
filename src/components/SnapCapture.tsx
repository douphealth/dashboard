// ─── SnapCapture ─────────────────────────────────────────────────────────────
// Floating capture button visible on every screen.
// Tap → camera/gallery → AI reads it → items auto-filed → done.
// Also accepts ANY file type (PDF, .docx, .txt, .csv, .json) via the
// long-press menu "Upload File" option and drag-and-drop anywhere on screen.

import { useState, useRef, useCallback, useEffect } from "react";
import DraggableFloatingDock from "@/components/DraggableFloatingDock";
import {
  Camera,
  X,
  Check,
  Loader2,
  Sparkles,
  AlertTriangle,
  Image as ImageIcon,
  Clipboard,
  FileUp,
  MoreHorizontal,
  Mic,
  EyeOff,
} from "lucide-react";
import { toast } from "sonner";
import { aiImageImport, aiAutonomousImport, aiFileImport } from "@/lib/aiImport";
import {
  describeUnsupported,
  isImageFile,
  isSupportedFile,
  prepareFile,
  compressImageFile,
} from "@/lib/fileIntake";
import { deduplicateItems } from "@/lib/dedup";
import { useBulkAddItems } from "@/hooks/useTableData";
import { TARGET_META, type ImportTarget } from "@/lib/importEngine";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SNAP_CAPTURE_OPEN_EVENT, VOICE_CAPTURE_OPEN_EVENT, type SnapCaptureMode } from "@/lib/captureEvents";
import { useSettingsStore } from "@/stores/settingsStore";

type SnapPhase = "idle" | "processing" | "review" | "saving" | "done";

interface SnapResult {
  categories: Array<{
    target: ImportTarget;
    items: Record<string, any>[];
    label: string;
    emoji: string;
  }>;
  totalItems: number;
  skippedDupes: number;
}

export default function SnapCapture({ showDock = true }: { showDock?: boolean } = {}) {
  const [phase, setPhase] = useState<SnapPhase>("idle");
  const [result, setResult] = useState<SnapResult | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [showActions, setShowActions] = useState(false);

  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);

  const bulkAddItems = useBulkAddItems();
  const setFloatingCaptureDockVisible = useSettingsStore(
    (state) => state.setFloatingCaptureDockVisible,
  );

  const reset = useCallback(() => {
    setPhase("idle");
    setResult(null);
    setPreview(null);
    setShowActions(false);
    busyRef.current = false;
  }, []);

  const executeImport = useCallback(
    async (snapResult: SnapResult) => {
      setPhase("saving");
      try {
        for (const cat of snapResult.categories) {
          await bulkAddItems(cat.target, cat.items as any);
        }
        setPhase("done");
        const breakdown = snapResult.categories
          .map((c) => `${c.emoji} ${c.items.length} ${c.label}`)
          .join(" · ");
        toast.success(`Filed: ${breakdown}`, {
          duration: 5000,
          description:
            snapResult.skippedDupes > 0
              ? `${snapResult.skippedDupes} duplicate(s) skipped`
              : undefined,
        });
        setTimeout(reset, 1600);
      } catch (err: any) {
        console.error("Snap import error:", err);
        toast.error(err?.message || "Could not file those items.");
        reset();
      }
    },
    [bulkAddItems, reset],
  );

  const processImportResult = useCallback(
    async (importResult: ReturnType<typeof aiImageImport> extends Promise<infer R> ? R : never) => {
      if (!importResult.totalItems) {
        toast.error("Could not read anything from that file.");
        reset();
        return;
      }

      let totalSkipped = 0;
      const categories: SnapResult["categories"] = [];
      for (const cat of importResult.categories) {
        const unique = await deduplicateItems(cat.target, cat.items);
        totalSkipped += cat.items.length - unique.length;
        if (unique.length > 0) {
          categories.push({
            target: cat.target,
            items: unique as Record<string, any>[],
            label: TARGET_META[cat.target]?.label ?? cat.target,
            emoji: TARGET_META[cat.target]?.emoji ?? "📄",
          });
        }
      }

      const totalItems = categories.reduce((s, c) => s + c.items.length, 0);
      if (totalItems === 0) {
        toast(`Everything in that file already exists (${totalSkipped} duplicates).`);
        reset();
        return;
      }

      const snapResult: SnapResult = { categories, totalItems, skippedDupes: totalSkipped };
      setResult(snapResult);

      if (categories.length === 1 && totalItems <= 5) {
        await executeImport(snapResult);
      } else {
        setPhase("review");
      }
    },
    [executeImport, reset],
  );

  const processImages = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter(isImageFile).slice(0, 4);
      if (imageFiles.length === 0) {
        toast.error("No image found. Try a photo or screenshot.");
        busyRef.current = false;
        return;
      }

      setPhase("processing");
      setShowActions(false);

      try {
        const encoded = await Promise.all(imageFiles.map((file) => compressImageFile(file, 1800, 0.88)));
        setPreview(encoded[0]);
        const importResult = await aiImageImport(encoded);
        await processImportResult(importResult);
      } catch (err: any) {
        console.error("Snap processing error:", err);
        toast.error(err?.message || "Processing failed. Try a clearer photo.");
        reset();
      }
    },
    [processImportResult, reset],
  );

  const processFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (busyRef.current) {
        toast.info("Capture is already processing. Finish it before adding another.");
        return;
      }

      const selected = files.slice(0, 4);
      if (files.length > 4) {
        toast.info("Using the first 4 files", {
          description: `${files.length - 4} additional file(s) were not included in this capture.`,
        });
      }

      const unsupported = selected.find((file) => !isSupportedFile(file));
      if (unsupported) {
        toast.error(describeUnsupported(unsupported));
        return;
      }

      busyRef.current = true;
      const imageFiles = selected.filter(isImageFile);
      if (imageFiles.length === selected.length) {
        await processImages(imageFiles);
        return;
      }

      setPhase("processing");
      setShowActions(false);
      try {
        const prepared = await Promise.all(selected.map(prepareFile));
        const importResult = await aiFileImport(prepared);
        await processImportResult(importResult);
      } catch (err: any) {
        console.error("File import error:", err);
        toast.error(err?.message || "Could not process that file.");
        reset();
      }
    },
    [processImages, processImportResult, reset],
  );

  const handleFiles = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      if (files.length > 0) processFiles(files);
    },
    [processFiles],
  );

  const cancelPressTimer = useCallback(() => {
    if (!longPressTimer.current) return;
    clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
  }, []);

  const handleFABDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    cancelPressTimer();
    longPressTimer.current = setTimeout(() => {
      longPressTimer.current = null;
      setShowActions(true);
      if (navigator.vibrate) navigator.vibrate(12);
    }, 420);
  }, [cancelPressTimer]);

  const handleFABUp = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    if (!longPressTimer.current) return;
    cancelPressTimer();
    cameraRef.current?.click();
  }, [cancelPressTimer]);

  useEffect(() => () => cancelPressTimer(), [cancelPressTimer]);

  const openVoiceCapture = useCallback(() => {
    setShowActions(false);
    window.dispatchEvent(new Event(VOICE_CAPTURE_OPEN_EVENT));
  }, []);

  const pasteFromClipboard = useCallback(async () => {
    setShowActions(false);
    if (busyRef.current) {
      toast.info("Capture is already processing.");
      return;
    }
    if (!navigator.clipboard) {
      toast.error("Clipboard API is unavailable in this browser. Use Ctrl/Cmd+V instead.");
      return;
    }

    // Rich clipboard first when the browser supports it (images/screenshots).
    if (typeof navigator.clipboard.read === "function") {
      try {
        const clipItems = await navigator.clipboard.read();
        for (const item of clipItems) {
          for (const type of item.types) {
            if (!type.startsWith("image/")) continue;
            const blob = await item.getType(type);
            await processFiles([new File([blob], "pasted-image.png", { type })]);
            return;
          }
        }
      } catch (err) {
        // Some browsers deny rich clipboard reads but still allow readText().
        console.debug("Rich clipboard read unavailable; falling back to text", err);
      }
    }

    if (typeof navigator.clipboard.readText === "function") {
      try {
        const text = await navigator.clipboard.readText();
        if (text.trim().length > 0) {
          busyRef.current = true;
          setPhase("processing");
          const importResult = await aiAutonomousImport(text);
          await processImportResult(importResult);
          return;
        }
      } catch (err) {
        console.debug("Clipboard text read unavailable", err);
      }
    }

    toast.error("Could not read the clipboard. Use Ctrl/Cmd+V or upload a file instead.");
  }, [processFiles, processImportResult]);

  // Opened from the phone Capture sheet, which has its own buttons instead of the dock.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const mode = (event as CustomEvent<{ mode?: SnapCaptureMode }>).detail?.mode;
      if (mode === "camera") cameraRef.current?.click();
      else if (mode === "gallery") galleryRef.current?.click();
      else if (mode === "file") fileRef.current?.click();
      else if (mode === "paste") void pasteFromClipboard();
    };
    window.addEventListener(SNAP_CAPTURE_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(SNAP_CAPTURE_OPEN_EVENT, onOpen);
  }, [pasteFromClipboard]);

  // Global paste (Ctrl+V an image or text anywhere)
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (busyRef.current) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) return;
      const items = Array.from(e.clipboardData?.items || []);
      const imageFiles = items
        .filter((i) => i.type.startsWith("image/"))
        .map((i) => i.getAsFile())
        .filter((f): f is File => f !== null);
      if (imageFiles.length > 0) {
        e.preventDefault();
        processFiles(imageFiles);
        return;
      }
      const text = e.clipboardData?.getData("text");
      if (text && text.trim().length > 0) {
        e.preventDefault();
        busyRef.current = true;
        setPhase("processing");
        aiAutonomousImport(text)
          .then(processImportResult)
          .catch((err) => {
            console.error("Paste import error:", err);
            toast.error("Could not process pasted text.");
            reset();
          });
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [processFiles, processImportResult, reset]);

  // Global drag-and-drop anywhere on screen
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      }
    };
    const handleDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.files?.length) return;
      if (busyRef.current) {
        e.preventDefault();
        toast.info("Capture is already processing.");
        return;
      }
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files);
      processFiles(files);
    };
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("drop", handleDrop);
    return () => {
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("drop", handleDrop);
    };
  }, [processFiles]);

  return (
    <>
      {phase === "idle" && showDock && (
        <div className="hidden lg:contents">
        <DraggableFloatingDock
          storageKey="mc-floating-snap-position-v2"
          defaultClassName="fixed bottom-[calc(env(safe-area-inset-bottom)+92px)] left-3 z-[90] lg:bottom-8 lg:left-auto lg:right-[104px]"
          label="Move capture controls"
        >
          <div className="relative flex items-center gap-1.5">
            <Popover open={showActions} onOpenChange={setShowActions}>
              <PopoverContent
                side="top"
                align="end"
                sideOffset={10}
                collisionPadding={12}
                className="z-[110] w-[min(320px,calc(100vw-24px))] rounded-[22px] border-border/45 bg-card/95 p-2 shadow-2xl backdrop-blur-2xl"
              >
                <div className="px-2.5 pb-2 pt-1">
                  <div className="text-[11px] font-extrabold tracking-tight text-foreground">Capture anything</div>
                  <div className="text-[9.5px] text-muted-foreground">AI reads it, classifies it, removes duplicates, then files it.</div>
                </div>
                {[
                  {
                    label: "Take photo",
                    detail: "Camera · document, whiteboard, receipt",
                    icon: Camera,
                    action: () => {
                      setShowActions(false);
                      cameraRef.current?.click();
                    },
                  },
                  {
                    label: "Choose image",
                    detail: "Photos or screenshots · up to 4",
                    icon: ImageIcon,
                    action: () => {
                      setShowActions(false);
                      galleryRef.current?.click();
                    },
                  },
                  {
                    label: "Upload file",
                    detail: "PDF, Office, CSV, text, image",
                    icon: FileUp,
                    action: () => {
                      setShowActions(false);
                      fileRef.current?.click();
                    },
                  },
                  {
                    label: "Paste",
                    detail: "Clipboard image or text",
                    icon: Clipboard,
                    action: () => void pasteFromClipboard(),
                  },
                  {
                    label: "Voice capture",
                    detail: "Speak naturally · AI transcribes & classifies",
                    icon: Mic,
                    action: openVoiceCapture,
                  },
                  {
                    label: "Hide floating buttons",
                    detail: "Hide this dock · restore it in Settings → Appearance",
                    icon: EyeOff,
                    action: () => {
                      setShowActions(false);
                      setFloatingCaptureDockVisible(false);
                      toast.success("Floating capture controls hidden", {
                        description: "Restore them in Settings → Appearance.",
                      });
                    },
                  },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={item.action}
                    className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition hover:bg-secondary/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/35"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/9 text-primary">
                      <item.icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-bold text-card-foreground">{item.label}</span>
                      <span className="block truncate text-[10px] text-muted-foreground">{item.detail}</span>
                    </span>
                  </button>
                ))}
              </PopoverContent>

            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="group grid h-11 w-11 place-items-center rounded-2xl border border-primary/20 bg-gradient-to-br from-primary to-accent text-primary-foreground shadow-[0_10px_28px_-12px_hsl(var(--primary)/0.8)] transition hover:-translate-y-0.5 hover:shadow-[0_14px_34px_-12px_hsl(var(--primary)/0.9)] active:translate-y-0 active:scale-95"
              title="Upload and AI-classify a file"
              aria-label="Upload and classify a file"
            >
              <FileUp className="h-[19px] w-[19px] transition-transform group-hover:scale-110" />
            </button>

            <button
              type="button"
              onPointerDown={handleFABDown}
              onPointerUp={handleFABUp}
              onPointerCancel={cancelPressTimer}
              onPointerLeave={cancelPressTimer}
              onContextMenu={(e) => {
                e.preventDefault();
                setShowActions(true);
              }}
              className="group grid h-11 w-11 place-items-center rounded-2xl border border-primary/20 bg-gradient-to-br from-primary to-accent text-primary-foreground shadow-[0_10px_28px_-12px_hsl(var(--primary)/0.8)] transition hover:-translate-y-0.5 hover:shadow-[0_14px_34px_-12px_hsl(var(--primary)/0.9)] active:translate-y-0 active:scale-95"
              title="Camera · long-press for more capture options"
              aria-label="Open camera capture"
            >
              <Camera className="h-5 w-5 transition-transform group-hover:scale-110" />
            </button>

            <button
              type="button"
              onClick={openVoiceCapture}
              className="group grid h-11 w-11 place-items-center rounded-2xl border border-primary/10 bg-secondary/70 text-foreground transition hover:-translate-y-0.5 hover:border-primary/25 hover:bg-primary/8 hover:text-primary active:translate-y-0 active:scale-95"
              title="Voice capture"
              aria-label="Open voice capture"
            >
              <Mic className="h-[19px] w-[19px] transition-transform group-hover:scale-110" />
            </button>

            <PopoverTrigger asChild>
              <button
                type="button"
                className="grid h-11 w-9 place-items-center rounded-2xl text-muted-foreground transition hover:bg-secondary hover:text-foreground active:scale-95"
                title="More capture options"
                aria-label="More capture options"
                aria-expanded={showActions}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </PopoverTrigger>
            </Popover>
          </div>
        </DraggableFloatingDock>
        </div>
      )}

      {(phase === "processing" || phase === "saving") && (
        <div className="fixed inset-0 z-[120] bg-background/80 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="w-full max-w-xs rounded-2xl border border-border/40 bg-card p-5 shadow-2xl space-y-4">
            {preview && (
              <img
                src={preview}
                alt="Captured import preview"
                className="w-full h-36 object-cover rounded-xl border border-border/40"
              />
            )}
            <div className="flex items-center gap-3">
              <Loader2 className="w-5 h-5 animate-spin text-primary shrink-0" />
              <div>
                <p className="text-sm font-semibold text-card-foreground">
                  {phase === "processing" ? "Reading content…" : "Filing items…"}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {phase === "processing"
                    ? "AI recognizing and categorizing…"
                    : "Saving to your database…"}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {phase === "review" && result && (
        <div
          className="fixed inset-0 z-[120] bg-background/70 backdrop-blur-sm flex items-end sm:items-center justify-center"
          onClick={reset}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border border-border/40 bg-card p-5 shadow-2xl space-y-4 max-h-[85vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-primary/15 flex items-center justify-center">
                <Sparkles className="w-4 h-4 text-primary" />
              </div>
              <div className="flex-1">
                <h3 className="text-sm font-semibold text-card-foreground">Capture Results</h3>
                <p className="text-[11px] text-muted-foreground">
                  {result.totalItems} items · confirm to file
                </p>
              </div>
              <button
                onClick={reset}
                className="p-1.5 rounded-lg hover:bg-secondary"
                aria-label="Close"
              >
                <X className="w-4 h-4 text-muted-foreground" />
              </button>
            </div>

            {preview && (
              <img
                src={preview}
                alt="Captured import preview"
                className="w-full h-32 object-cover rounded-xl border border-border/40"
              />
            )}

            <div className="space-y-2">
              {result.categories.map((cat) => (
                <div
                  key={cat.target}
                  className="flex items-center gap-3 p-3 rounded-xl bg-secondary/50 border border-border/30"
                >
                  <span className="text-lg">{cat.emoji}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-card-foreground">{cat.label}</p>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {cat.items
                        .slice(0, 3)
                        .map((it) => it.title || it.name || it.label || "Item")
                        .join(", ")}
                      {cat.items.length > 3 && ` +${cat.items.length - 3} more`}
                    </p>
                  </div>
                  <span className="text-xs font-bold text-primary">{cat.items.length}</span>
                </div>
              ))}
              {result.skippedDupes > 0 && (
                <div className="flex items-center gap-2 px-1">
                  <AlertTriangle className="w-3.5 h-3.5 text-muted-foreground" />
                  <p className="text-[11px] text-muted-foreground">
                    {result.skippedDupes} duplicate(s) skipped
                  </p>
                </div>
              )}
            </div>

            <div className="flex gap-2 pt-1">
              <button
                onClick={reset}
                className="flex-1 py-2.5 rounded-xl border border-border/50 text-xs font-medium text-muted-foreground hover:bg-secondary transition-all"
              >
                Discard
              </button>
              <button
                onClick={() => executeImport(result)}
                className="flex-[2] flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-primary to-accent text-primary-foreground text-xs font-semibold shadow-lg shadow-primary/25"
              >
                <Check className="w-4 h-4" /> File {result.totalItems} Items
              </button>
            </div>
          </div>
        </div>
      )}

      {phase === "done" && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center pointer-events-none">
          <div className="flex flex-col items-center gap-3 rounded-2xl bg-card/95 border border-border/40 px-8 py-6 shadow-2xl animate-in zoom-in-95 fade-in duration-200">
            <div className="w-12 h-12 rounded-full bg-primary/15 flex items-center justify-center">
              <Check className="w-6 h-6 text-primary" />
            </div>
            <p className="text-sm font-semibold text-card-foreground">Filed!</p>
          </div>
        </div>
      )}

      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleFiles}
      />
      <input
        ref={galleryRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleFiles}
      />
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.log,.ics,.vcf,image/*"
        multiple
        className="hidden"
        onChange={handleFiles}
      />
    </>
  );
}
