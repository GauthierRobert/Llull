// Persisted layout UI state: the open panel (which names the workspace), the last panel of each workspace, dock expansion. In the narrow
// drawer layout (shell.css) both docks start closed without touching the stored desktop preference until the user toggles one, and
// opening one closes the other: side by side they would leave almost no viewport.

import { create } from 'zustand';
import { isRecord } from '@lib/isRecord';
import { WORKSPACE_IDS, homePanel, isPanelId, workspaceOfPanel, type PanelId, type WorkspaceId } from '@ui/workspaces/workspacePanels';
import { readStored, writeStored } from './persistence';

const STORAGE_KEY = 'llull-layout';

/** The shell.css drawer-layout breakpoint. */
const DRAWER_LAYOUT_QUERY = '(max-width: 1024px)';

function isDrawerLayout(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.(DRAWER_LAYOUT_QUERY).matches === true;
}

type LastPanels = Readonly<Partial<Record<WorkspaceId, PanelId>>>;

interface PersistedLayout {
  sidebarTab: PanelId;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  /** Where the user left each workspace: coming back opens the same panel. */
  lastPanels: LastPanels;
}

// Properties float in with a selection by default (Figma/Blender N panel); the browser panel starts as a rail.
const DEFAULT_LAYOUT: PersistedLayout = { sidebarTab: 'objects', sidebarOpen: false, inspectorOpen: true, lastPanels: {} };

function readLastPanels(value: unknown): LastPanels {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    WORKSPACE_IDS.flatMap((id) => {
      const panel = value[id];
      return isPanelId(panel) && workspaceOfPanel(panel) === id ? [[id, panel]] : [];
    }),
  );
}

const booleanOr = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

function readStoredLayout(): PersistedLayout {
  const stored = readStored(STORAGE_KEY);
  if (!isRecord(stored)) return DEFAULT_LAYOUT;
  return {
    sidebarTab: isPanelId(stored.sidebarTab) ? stored.sidebarTab : DEFAULT_LAYOUT.sidebarTab,
    sidebarOpen: booleanOr(stored.sidebarOpen, DEFAULT_LAYOUT.sidebarOpen),
    inspectorOpen: booleanOr(stored.inspectorOpen, DEFAULT_LAYOUT.inspectorOpen),
    lastPanels: readLastPanels(stored.lastPanels),
  };
}

interface LayoutStoreState extends PersistedLayout {
  /** Re-selecting the open tab collapses the sidebar. */
  selectSidebarTab(tab: PanelId): void;
  /** Opens the panel (and its workspace); never collapses it. */
  openPanel(tab: PanelId): void;
  /** Opens the workspace on the panel it was left on. */
  selectWorkspace(workspace: WorkspaceId): void;
  toggleSidebar(): void;
  toggleInspector(): void;
}

export const useLayoutStore = create<LayoutStoreState>()((set, get) => {
  // Persist only the changed fields: a dock forced closed by the drawer layout never overwrites the desktop preference.
  const commit = (patch: Partial<PersistedLayout>): void => {
    writeStored(STORAGE_KEY, { ...readStoredLayout(), ...patch });
    set(patch);
  };
  // Drawer layout only, and not persisted: the desktop preference for the other dock survives.
  const closeInDrawer = (dock: 'sidebarOpen' | 'inspectorOpen'): void => {
    if (isDrawerLayout()) set({ [dock]: false });
  };
  const openSidebar = (patch: Partial<PersistedLayout>): void => {
    commit({ ...patch, sidebarOpen: true });
    closeInDrawer('inspectorOpen');
  };

  const openPanel = (tab: PanelId): void =>
    openSidebar({ sidebarTab: tab, lastPanels: { ...get().lastPanels, [workspaceOfPanel(tab)]: tab } });

  return {
    ...readStoredLayout(),
    ...(isDrawerLayout() ? { sidebarOpen: false, inspectorOpen: false } : {}),

    selectSidebarTab(tab: PanelId): void {
      const { sidebarTab, sidebarOpen } = get();
      if (tab === sidebarTab && sidebarOpen) commit({ sidebarOpen: false });
      else openPanel(tab);
    },

    toggleSidebar(): void {
      if (get().sidebarOpen) commit({ sidebarOpen: false });
      else openSidebar({});
    },

    toggleInspector(): void {
      const inspectorOpen = !get().inspectorOpen;
      commit({ inspectorOpen });
      if (inspectorOpen) closeInDrawer('sidebarOpen');
    },

    openPanel,

    selectWorkspace(workspace: WorkspaceId): void {
      openPanel(get().lastPanels[workspace] ?? homePanel(workspace));
    },
  };
});
