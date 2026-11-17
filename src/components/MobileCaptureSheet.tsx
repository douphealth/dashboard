import { Camera, ClipboardPaste, FileUp, ImageIcon, Keyboard, Mic, Sparkles } from "lucide-react";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer";
import { openQuickCapture, openSnapCapture, openVoiceCapture } from "@/lib/captureEvents";

/**
 * Phone capture hub opened from the centre button of the bottom bar.
 * Each action fires synchronously inside the tap so the browser allows mic / camera access.
 */
export default function MobileCaptureSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const run = (action: () => void) => () => {
    action();
    onOpenChange(false);
  };
  const more = [
    { label: "Type it", detail: "Task, note, idea or link", icon: Keyboard, action: openQuickCapture },
    { label: "Take photo", detail: "Whiteboard, receipt, page", icon: Camera, action: () => openSnapCapture("camera") },
    { label: "Choose image", detail: "Photos or screenshots", icon: ImageIcon, action: () => openSnapCapture("gallery") },
    { label: "Upload file", detail: "PDF, Office, CSV, text", icon: FileUp, action: () => openSnapCapture("file") },
    { label: "Paste", detail: "Copied text or image", icon: ClipboardPaste, action: () => openSnapCapture("paste") },
    { label: "Speak anything", detail: "AI decides: note, idea…", icon: Sparkles, action: () => openVoiceCapture() },
  ];
  return (
    <Drawer open={open} onOpenChange={onOpenChange} shouldScaleBackground={false}>
      <DrawerContent className="mc-capture-sheet lg:hidden">
        <div className="mc-capture-sheet-head">
          <DrawerTitle>Add something</DrawerTitle>
          <DrawerDescription>Nothing is saved until you review it.</DrawerDescription>
        </div>
        <button type="button" className="mc-capture-voice" onClick={run(() => openVoiceCapture("tasks"))}>
          <span className="mc-capture-voice-icon"><Mic size={26} strokeWidth={2} /></span>
          <span className="mc-capture-voice-copy">
            <strong>Speak a task</strong>
            <span>Talk in Greek or English, then check it and save</span>
          </span>
        </button>
        <div className="mc-capture-grid">
          {more.map((item) => (
            <button key={item.label} type="button" className="mc-capture-tile" onClick={run(item.action)}>
              <span className="mc-capture-tile-icon"><item.icon size={20} /></span>
              <strong>{item.label}</strong>
              <span>{item.detail}</span>
            </button>
          ))}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
