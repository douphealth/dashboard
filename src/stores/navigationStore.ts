import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resilientWebStorage } from "@/lib/resilientStorage";
import { sanitizeSidebarLayout, type SidebarLayout } from "@/lib/sidebarLayout";
import {
  DEFAULT_PINNED_SECTIONS,
  MAX_PINNED_SECTIONS,
  sanitizeNavigation,
  upgradeLegacyPins,
} from "@/lib/navigationPreferences";
import { recordVisit, type SectionVisits } from "@/lib/navigationSmart";
export { sanitizeNavigation } from "@/lib/navigationPreferences";

interface NavigationState {
  sidebarLayout?: SidebarLayout;
  setSidebarLayout: (layout: SidebarLayout) => void;
  setPinnedSections: (sections: string[]) => void;
  resetSidebarLayout: () => void;
  activeSection: string;
  setActiveSection: (section: string) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  density: "comfortable" | "compact";
  setDensity: (density: "comfortable" | "compact") => void;
  toggleSidebar: () => void;
  recentSections: string[];
  /** Device-only usage counts that power navigation suggestions. */
  sectionVisits: SectionVisits;
  clearSectionVisits: () => void;
  pinnedSections: string[];
  togglePinnedSection: (section: string) => void;
  closedGroups: string[];
  setClosedGroups: (groups: string[]) => void;
  pushRecent: (section: string) => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  importModalOpen: boolean;
  setImportModalOpen: (open: boolean) => void;
  focusTaskId: string | null;
  setFocusTaskId: (id: string | null) => void;
  focusEntity: { type: string; id: string; label?: string } | null;
  setFocusEntity: (e: { type: string; id: string; label?: string } | null) => void;
}
const validSection = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
export const useNavigationStore = create<NavigationState>()(
  persist(
    (set) => ({
      sidebarLayout: undefined,
      setSidebarLayout: (layout) => set({ sidebarLayout: sanitizeSidebarLayout(layout) }),
      setPinnedSections: (sections) => set({ pinnedSections: [...new Set(sections.filter(validSection))].slice(0, MAX_PINNED_SECTIONS) }),
      resetSidebarLayout: () => set({ sidebarLayout: undefined, pinnedSections: [...DEFAULT_PINNED_SECTIONS], closedGroups: ["Growth", "Tools"] }),
      activeSection: "dashboard",
      setActiveSection: (section) => {
        if (!validSection(section)) return;
        set((state) => ({
          activeSection: section,
          sectionVisits: state.activeSection === section ? state.sectionVisits : recordVisit(state.sectionVisits, section),
          recentSections: [section, ...state.recentSections.filter((s) => s !== section)].slice(
            0,
            8,
          ),
        }));
      },
      sidebarOpen: false,
      setSidebarOpen: (open) => set({ sidebarOpen: open }),
      sidebarCollapsed: false,
      setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
      density: "comfortable",
      setDensity: (density) => set({ density }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      recentSections: [],
      sectionVisits: {},
      clearSectionVisits: () => set({ sectionVisits: {} }),
      pinnedSections: DEFAULT_PINNED_SECTIONS,
      togglePinnedSection: (section) => {
        if (!validSection(section)) return;
        set((state) => ({
          pinnedSections: state.pinnedSections.includes(section)
            ? state.pinnedSections.filter((id) => id !== section)
            : state.pinnedSections.length < MAX_PINNED_SECTIONS
              ? [...state.pinnedSections, section]
              : state.pinnedSections,
        }));
      },
      closedGroups: ["Growth", "Tools"],
      setClosedGroups: (closedGroups) => set({ closedGroups }),
      pushRecent: (section) => {
        if (validSection(section))
          set((state) => ({
            recentSections: [section, ...state.recentSections.filter((s) => s !== section)].slice(
              0,
              8,
            ),
          }));
      },
      commandPaletteOpen: false,
      setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
      importModalOpen: false,
      setImportModalOpen: (open) => set({ importModalOpen: open }),
      focusTaskId: null,
      setFocusTaskId: (id) => set({ focusTaskId: id }),
      focusEntity: null,
      setFocusEntity: (focusEntity) => set({ focusEntity }),
    }),
    {
      name: "mc-navigation-v1",
      storage: createJSONStorage(() => resilientWebStorage),
      version: 6,
      migrate: (persisted, version) => {
        const clean = sanitizeNavigation(persisted);
        // v4: GitHub and Cloudflare join the default pins (only for untouched defaults).
        return version < 4
          ? { ...clean, pinnedSections: upgradeLegacyPins(clean.pinnedSections) }
          : clean;
      },
      merge: (persisted, current) => ({ ...current, ...sanitizeNavigation(persisted) }),
      partialize: (state) => ({
        sidebarLayout: state.sidebarLayout,
        activeSection: state.activeSection,
        recentSections: state.recentSections,
        sectionVisits: state.sectionVisits,
        sidebarCollapsed: state.sidebarCollapsed,
        density: state.density,
        pinnedSections: state.pinnedSections,
        closedGroups: state.closedGroups,
      }),
    },
  ),
);
