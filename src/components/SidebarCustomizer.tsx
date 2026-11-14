import { MAX_PINNED_SECTIONS } from "@/lib/navigationPreferences";
import { useMemo, useReducer, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Eye, EyeOff, GripVertical, LayoutTemplate, Pencil, Pin, PinOff,
  Plus, Redo2, RotateCcw, Sparkles, Trash2, Undo2, X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useWorkspaceLayout } from "@/hooks/useWorkspaceLayout";
import { useNavigationStore } from "@/stores/navigationStore";
import { defaultSidebarLayout, moveSection, orderedSections, removeCategory, sectionCategory, type SidebarLayout } from "@/lib/sidebarLayout";
import {
  ALWAYS_VISIBLE, MIN_VISITS_FOR_SUGGESTIONS, NAV_PRESETS, applyPreset, applySuggestion, matchesSection, navigationSuggestions,
  totalVisits, usageLabel, type NavPreset, type NavState, type NavSuggestion,
} from "@/lib/navigationSmart";
import { WORKSPACE_GROUPS } from "@/lib/workspaceCatalog";

type Filter = "all" | "pinned" | "hidden" | "most" | "unused";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" }, { id: "pinned", label: "Pinned" }, { id: "hidden", label: "Hidden" },
  { id: "most", label: "Most used" }, { id: "unused", label: "Never opened" },
];
const SUGGESTION_ICON = { pin: Pin, unpin: PinOff, show: Eye, hide: EyeOff } as const;
const SUGGESTION_VERB = { pin: "Pin", unpin: "Unpin", show: "Show", hide: "Hide" } as const;
const current = (): NavState => {
  const s = useNavigationStore.getState();
  return { layout: s.sidebarLayout ?? defaultSidebarLayout(), pins: s.pinnedSections };
};
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const isTyping = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

export default function SidebarCustomizer({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { all, layout } = useWorkspaceLayout();
  const { setSidebarLayout, pinnedSections, setPinnedSections, resetSidebarLayout, sectionVisits, clearSectionVisits } = useNavigationStore();
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [dragged, setDragged] = useState<string | null>(null);
  const [draggedPin, setDraggedPin] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [confirmReset, setConfirmReset] = useState(false);
  const [allSuggestions, setAllSuggestions] = useState(false);
  const history = useRef<{ past: NavState[]; future: NavState[] }>({ past: [], future: [] });
  const [, rerender] = useReducer((x: number) => x + 1, 0);

  const sections = orderedSections(all, layout, true);
  const byId = useMemo(() => new Map(all.map(s => [s.id, s])), [all]);
  const total = totalVisits(sectionVisits);
  const mostUsed = useMemo(() => new Set([...all].filter(s => sectionVisits[s.id]).sort((a, b) => sectionVisits[b.id].count - sectionVisits[a.id].count).slice(0, 10).map(s => s.id)), [all, sectionVisits]);
  const suggestions = navigationSuggestions(all, { layout, pins: pinnedSections }, sectionVisits, MAX_PINNED_SECTIONS).filter(s => !dismissed.includes(s.key));

  const apply = (next: NavState) => {
    const now = current();
    if (next.layout !== now.layout) setSidebarLayout(next.layout);
    if (!sameList(next.pins, now.pins)) setPinnedSections(next.pins);
  };
  const commit = (next: NavState) => {
    const before = current();
    if (next.layout === before.layout && sameList(next.pins, before.pins)) return;
    history.current = { past: [...history.current.past, before].slice(-60), future: [] };
    apply(next);
    rerender();
  };
  const saveLayout = (next: SidebarLayout) => commit({ layout: next, pins: current().pins });
  const savePins = (pins: string[]) => commit({ layout: current().layout, pins });
  const undo = () => {
    const prev = history.current.past.at(-1);
    if (!prev) return;
    history.current = { past: history.current.past.slice(0, -1), future: [current(), ...history.current.future] };
    apply(prev); rerender();
  };
  const redo = () => {
    const next = history.current.future[0];
    if (!next) return;
    history.current = { past: [...history.current.past, current()], future: history.current.future.slice(1) };
    apply(next); rerender();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z" && event.key.toLowerCase() !== "y" || isTyping(event.target)) return;
    event.preventDefault();
    if (event.key.toLowerCase() === "y" || event.shiftKey) redo(); else undo();
  };

  const move = (id: string, category: string, before?: string) => {
    const now = current();
    commit({ layout: moveSection(now.layout, all, id, category, before), pins: now.pins.filter(pin => pin !== id) });
  };
  const toggleHidden = (id: string) => {
    const l = current().layout;
    saveLayout({ ...l, hiddenSections: l.hiddenSections.includes(id) ? l.hiddenSections.filter(h => h !== id) : [...l.hiddenSections, id] });
  };
  const togglePin = (id: string) => {
    const pins = current().pins;
    if (pins.includes(id)) savePins(pins.filter(p => p !== id));
    else if (pins.length < MAX_PINNED_SECTIONS) savePins([...pins, id]);
  };
  const movePin = (id: string, beforeId?: string) => {
    const pins = current().pins.filter(p => p !== id);
    const index = beforeId ? pins.indexOf(beforeId) : -1;
    if (index >= 0) pins.splice(index, 0, id); else pins.push(id);
    savePins(pins);
  };
  const rename = (id: string, value: string) => {
    const l = current().layout;
    const original = byId.get(id)?.originalLabel ?? "";
    const label = value.trim().slice(0, 60);
    const labels = { ...l.labels };
    if (!label || label === original) delete labels[id]; else labels[id] = label;
    if ((l.labels[id] ?? "") !== (labels[id] ?? "")) saveLayout({ ...l, labels });
    setRenaming(null);
  };
  const setCategoryHidden = (ids: string[], hide: boolean) => {
    const l = current().layout;
    const set = new Set(l.hiddenSections);
    for (const id of ids) if (hide && !ALWAYS_VISIBLE.includes(id)) set.add(id); else if (!hide) set.delete(id);
    saveLayout({ ...l, hiddenSections: [...set] });
  };
  const addCategory = () => {
    if (!name.trim()) return;
    const l = current().layout;
    saveLayout({ ...l, categories: [...l.categories, { id: `category-${crypto.randomUUID()}`, label: name.trim() }] });
    setName("");
  };
  const moveCategory = (index: number, direction: number) => {
    const l = current().layout;
    const categories = [...l.categories];
    const other = categories[index + direction];
    if (!other) return;
    categories[index + direction] = categories[index]; categories[index] = other;
    saveLayout({ ...l, categories });
  };
  const runSuggestion = (s: NavSuggestion) => commit(applySuggestion(current(), s, MAX_PINNED_SECTIONS));
  const runAllSuggestions = () => {
    commit(suggestions.reduce((state, s) => applySuggestion(state, s, MAX_PINNED_SECTIONS), current()));
    toast.success(`${suggestions.length} suggestion${suggestions.length === 1 ? "" : "s"} applied`, { action: { label: "Undo", onClick: undo } });
  };
  const runPreset = (preset: NavPreset) => {
    commit(applyPreset(all, current(), preset, sectionVisits));
    toast.success(`${preset.label} layout applied`, { description: "Hidden sections keep all their data.", action: { label: "Undo", onClick: undo } });
  };
  const presetActive = (preset: NavPreset) => {
    const target = new Set(applyPreset(all, { layout, pins: pinnedSections }, preset, sectionVisits).layout.hiddenSections);
    const now = layout.hiddenSections.filter(id => byId.has(id));
    return now.length === target.size && now.every(id => target.has(id));
  };

  const searching = query.trim().length > 0 || filter !== "all";
  const shown = (id: string) => {
    const s = byId.get(id);
    if (!s || !matchesSection(s, query)) return false;
    switch (filter) {
      case "pinned": return pinnedSections.includes(id);
      case "hidden": return layout.hiddenSections.includes(id);
      case "most": return mostUsed.has(id);
      case "unused": return !sectionVisits[id];
      default: return true;
    }
  };
  const counts: Record<Filter, number> = {
    all: all.length,
    pinned: pinnedSections.filter(id => byId.has(id)).length,
    hidden: layout.hiddenSections.filter(id => byId.has(id)).length,
    most: mostUsed.size,
    unused: all.filter(s => !sectionVisits[s.id]).length,
  };
  const pinnedList = pinnedSections.map(id => byId.get(id)).filter((s): s is NonNullable<typeof s> => Boolean(s));
  const canUndo = history.current.past.length > 0, canRedo = history.current.future.length > 0;

  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="mc-nav-editor" onKeyDown={onKeyDown}>
    <header className="mc-nav-editor-head">
      <div className="mc-nav-editor-titlebar">
        <div className="min-w-0">
          <DialogTitle>Customize navigation</DialogTitle>
          <DialogDescription>Changes save instantly and follow you to every device. Hiding a section never deletes its data.</DialogDescription>
        </div>
        <div className="mc-nav-editor-history">
          <Button variant="ghost" size="icon" aria-label="Undo last change" title="Undo (Ctrl/⌘ Z)" disabled={!canUndo} onClick={undo}><Undo2 size={16} /></Button>
          <Button variant="ghost" size="icon" aria-label="Redo change" title="Redo (Ctrl/⌘ Shift Z)" disabled={!canRedo} onClick={redo}><Redo2 size={16} /></Button>
        </div>
      </div>
      <input aria-label="Search navigation sections" placeholder="Find a section by name, purpose or keyword…" value={query} onChange={event => setQuery(event.target.value)} className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm" />
      <div className="mc-nav-filters" role="group" aria-label="Filter sections">
        {FILTERS.map(f => <button key={f.id} type="button" className="mc-nav-chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}<span>{counts[f.id]}</span></button>)}
      </div>
    </header>

    <div className="mc-nav-editor-scroll">
      {!searching && <>
        <section className="mc-nav-panel" aria-labelledby="nav-smart-title">
          <div className="mc-nav-panel-head">
            <h3 id="nav-smart-title"><Sparkles size={16} aria-hidden="true" />Smart suggestions</h3>
            {suggestions.length > 1 && <Button size="sm" variant="outline" onClick={runAllSuggestions}><Check size={14} />Apply all</Button>}
          </div>
          {suggestions.length ? <ul className="mc-nav-suggestions">
            {(allSuggestions ? suggestions : suggestions.slice(0, 4)).map(s => { const Icon = SUGGESTION_ICON[s.kind]; return <li key={s.key}>
              <Icon size={16} className="text-primary" aria-hidden="true" />
              <span className="min-w-0"><strong>{SUGGESTION_VERB[s.kind]} {s.label}</strong><small>{s.reason}</small></span>
              <Button size="sm" onClick={() => runSuggestion(s)}>{SUGGESTION_VERB[s.kind]}</Button>
              <Button size="icon" variant="ghost" aria-label={`Dismiss suggestion to ${SUGGESTION_VERB[s.kind].toLowerCase()} ${s.label}`} onClick={() => setDismissed(d => [...d, s.key])}><X size={14} /></Button>
            </li>; })}
          </ul> : null}
          {suggestions.length > 4 && <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setAllSuggestions(v => !v)}>{allSuggestions ? "Show fewer" : `Show ${suggestions.length - 4} more`}</Button>}
          {!suggestions.length && <p className="mc-nav-muted">{total < MIN_VISITS_FOR_SUGGESTIONS
            ? `Suggestions appear once you've used the app a little (${total} of ${MIN_VISITS_FOR_SUGGESTIONS} section visits on this device).`
            : "Your menu already matches how you work. Nothing to suggest right now."}</p>}
        </section>

        <section className="mc-nav-panel" aria-labelledby="nav-presets-title">
          <div className="mc-nav-panel-head"><h3 id="nav-presets-title"><LayoutTemplate size={16} aria-hidden="true" />Quick layouts</h3></div>
          <div className="mc-nav-presets">
            {NAV_PRESETS.map(p => { const locked = Boolean(p.mostUsed) && total < MIN_VISITS_FOR_SUGGESTIONS; const active = !locked && presetActive(p); return (
              <button key={p.id} type="button" className="mc-nav-preset" aria-pressed={active} disabled={locked} title={locked ? "Available after a few more section visits" : p.description} onClick={() => runPreset(p)}>
                <strong>{p.label}{active && <Check size={14} aria-hidden="true" />}</strong><small>{p.description}</small>
              </button>); })}
          </div>
          <p className="mc-nav-muted">Layouts only change what's visible. Pinned sections, Today and Settings always stay.</p>
        </section>

        <section className="mc-nav-panel" aria-labelledby="nav-pins-title">
          <div className="mc-nav-panel-head"><h3 id="nav-pins-title"><Pin size={16} aria-hidden="true" />Pinned · top of your menu</h3><span className="mc-nav-muted">{pinnedList.length}/{MAX_PINNED_SECTIONS}</span></div>
          {pinnedList.length ? <ol className="mc-nav-pins">
            {pinnedList.map((item, i) => <li key={item.id} draggable onDragStart={e => { setDraggedPin(item.id); e.dataTransfer.setData("text/plain", item.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => setDraggedPin(null)} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (draggedPin && draggedPin !== item.id) movePin(draggedPin, item.id); setDraggedPin(null); }}>
              <GripVertical size={14} className="text-muted-foreground" aria-hidden="true" />
              <item.icon size={16} className="text-primary" aria-hidden="true" />
              <span className="min-w-0 truncate">{item.label}</span>
              <Button variant="ghost" size="icon" aria-label={`Move pinned ${item.label} up`} disabled={i === 0} onClick={() => movePin(item.id, pinnedList[i - 1]?.id)}><ArrowUp size={14} /></Button>
              <Button variant="ghost" size="icon" aria-label={`Move pinned ${item.label} down`} disabled={i === pinnedList.length - 1} onClick={() => movePin(item.id, pinnedList[i + 2]?.id)}><ArrowDown size={14} /></Button>
              <Button variant="ghost" size="icon" aria-label={`Unpin ${item.label}`} onClick={() => togglePin(item.id)}><PinOff size={14} /></Button>
            </li>)}
          </ol> : <p className="mc-nav-muted">Nothing pinned. Use the pin button on any section below.</p>}
        </section>
      </>}

      {layout.categories.map((category, index) => {
        const members = sections.filter(s => sectionCategory(s, layout) === category.id);
        const filtered = members.filter(s => shown(s.id));
        if (searching && !filtered.length) return null;
        const isCollapsed = !searching && collapsed.includes(category.id);
        const allHidden = members.length > 0 && members.every(s => layout.hiddenSections.includes(s.id));
        return <section key={category.id} className="mc-nav-editor-category" aria-label={`${category.label} category`} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (dragged) move(dragged, category.id); setDragged(null); }}>
          <div className="mc-nav-editor-category-head">
            <Button variant="ghost" size="icon" aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${category.label}`} aria-expanded={!isCollapsed} onClick={() => setCollapsed(c => c.includes(category.id) ? c.filter(x => x !== category.id) : [...c, category.id])}>{isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}</Button>
            <input aria-label={`Rename ${category.label} category`} maxLength={80} defaultValue={category.label} key={`${category.id}-${category.label}`} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={e => { const label = e.target.value.trim(); if (label && label !== category.label) { const l = current().layout; saveLayout({ ...l, categories: l.categories.map(c => c.id === category.id ? { ...c, label } : c) }); } else e.target.value = category.label; }} />
            <span className="text-xs text-muted-foreground">{members.length}</span>
            {members.length > 0 && <Button variant="ghost" size="icon" aria-label={`${allHidden ? "Show" : "Hide"} every section in ${category.label}`} title={allHidden ? "Show all in category" : "Hide all in category"} onClick={() => setCategoryHidden(members.map(s => s.id), !allHidden)}>{allHidden ? <EyeOff size={16} /> : <Eye size={16} />}</Button>}
            <Button variant="ghost" size="icon" aria-label={`Move ${category.label} category up`} title="Move category up" disabled={index === 0} onClick={() => moveCategory(index, -1)}><ArrowUp size={16} /></Button>
            <Button variant="ghost" size="icon" aria-label={`Move ${category.label} category down`} title="Move category down" disabled={index === layout.categories.length - 1} onClick={() => moveCategory(index, 1)}><ArrowDown size={16} /></Button>
            {!WORKSPACE_GROUPS.some(g => g === category.id) && <Button variant="ghost" size="icon" aria-label={`Delete ${category.label} category`} title="Delete category; sections return to their original categories" onClick={() => saveLayout(removeCategory(current().layout, category.id))}><Trash2 size={16} /></Button>}
          </div>
          {!isCollapsed && filtered.map(item => {
            const position = members.findIndex(s => s.id === item.id);
            const hidden = layout.hiddenSections.includes(item.id);
            const pinned = pinnedSections.includes(item.id);
            const renamed = item.label !== item.originalLabel;
            return <div key={item.id} className="mc-nav-editor-row" data-hidden={hidden} draggable={renaming !== item.id} onDragStart={e => { setDragged(item.id); e.dataTransfer.setData("text/plain", item.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => setDragged(null)} onDrop={e => { e.stopPropagation(); e.preventDefault(); if (dragged) move(dragged, category.id, item.id); setDragged(null); }}>
              <GripVertical size={16} className="text-muted-foreground" aria-hidden="true" />
              <item.icon size={18} className="text-primary" aria-hidden="true" />
              {renaming === item.id
                ? <form className="mc-nav-rename" onSubmit={e => { e.preventDefault(); rename(item.id, new FormData(e.currentTarget).get("label") as string); }}>
                    <input name="label" aria-label={`New name for ${item.originalLabel}`} defaultValue={item.label} maxLength={60} autoFocus onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); e.currentTarget.value = item.label; setRenaming(null); } }} onBlur={e => rename(item.id, e.target.value)} />
                    {renamed && <Button type="button" size="sm" variant="ghost" onMouseDown={e => e.preventDefault()} onClick={() => rename(item.id, "")}>Original name</Button>}
                  </form>
                : <span className="mc-nav-editor-name">
                    <span>{item.label}{renamed && <small>was {item.originalLabel}</small>}{pinned && <small>Pinned</small>}{hidden && <small>Hidden</small>}</span>
                    <small className="mc-nav-usage">{usageLabel(sectionVisits[item.id])}</small>
                  </span>}
              <select aria-label={`Category for ${item.label}`} value={category.id} onChange={e => move(item.id, e.target.value)}>{layout.categories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
              <div className="mc-nav-editor-actions">
                <Button variant="ghost" size="icon" aria-label={`Rename ${item.label}`} title="Rename section" onClick={() => setRenaming(item.id)}><Pencil size={16} /></Button>
                <Button variant="ghost" size="icon" aria-label={`Move ${item.label} up`} title="Move section up" disabled={position === 0} onClick={() => move(item.id, category.id, members[position - 1]?.id)}><ArrowUp size={16} /></Button>
                <Button variant="ghost" size="icon" aria-label={`Move ${item.label} down`} title="Move section down" disabled={position === members.length - 1} onClick={() => { const next = members[position + 1]; if (next) { const now = current(); commit({ layout: moveSection(now.layout, all, next.id, category.id, item.id), pins: now.pins.filter(pin => pin !== item.id && pin !== next.id) }); } }}><ArrowDown size={16} /></Button>
                <Button variant="ghost" size="icon" aria-label={`${pinned ? "Unpin" : "Pin"} ${item.label}`} title={pinned ? "Unpin section" : "Pin section"} disabled={!pinned && pinnedSections.length >= MAX_PINNED_SECTIONS} onClick={() => togglePin(item.id)}>{pinned ? <PinOff size={16} /> : <Pin size={16} />}</Button>
                <Button variant="ghost" size="icon" aria-label={`${hidden ? "Show" : "Hide"} ${item.label}`} title={hidden ? "Show section" : "Hide section"} onClick={() => toggleHidden(item.id)}>{hidden ? <EyeOff size={16} /> : <Eye size={16} />}</Button>
              </div>
            </div>;
          })}
          {!isCollapsed && !members.length && <p className="py-3 text-sm text-muted-foreground">No sections. Drag one here or pick this category from a section's menu.</p>}
        </section>;
      })}
      {searching && !all.some(s => shown(s.id)) && <p className="mc-nav-muted py-8 text-center">No sections match. Try another word or the All filter.</p>}

      <form className="mc-nav-add" onSubmit={event => { event.preventDefault(); addCategory(); }}>
        <input aria-label="New category name" placeholder="New category, e.g. Clients" maxLength={80} value={name} onChange={event => setName(event.target.value)} className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm" />
        <Button type="submit" variant="outline" disabled={!name.trim()}><Plus size={16} />Add category</Button>
      </form>
    </div>

    <footer className="mc-nav-editor-footer">
      {confirmReset ? <><span className="text-sm">Restore default navigation?</span><Button variant="destructive" onClick={() => { history.current = { past: [...history.current.past, current()], future: [] }; resetSidebarLayout(); setConfirmReset(false); rerender(); toast.success("Default navigation restored", { action: { label: "Undo", onClick: undo } }); }}>Restore</Button><Button variant="ghost" onClick={() => setConfirmReset(false)}>Cancel</Button></> : <>
        <Button variant="ghost" onClick={() => setConfirmReset(true)}><RotateCcw size={16} />Restore defaults</Button>
        {total > 0 && <Button variant="ghost" title="Forget which sections you open on this device" onClick={() => { clearSectionVisits(); toast.success("Usage history cleared on this device"); }}>Clear usage</Button>}
      </>}
      <Button className="ml-auto" onClick={() => onOpenChange(false)}>Done</Button>
    </footer>
  </DialogContent></Dialog>;
}
