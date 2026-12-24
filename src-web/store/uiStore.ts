import { create } from 'zustand';
import type { RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import type { RemoteNodeDefSummary } from '@/core/registry/remoteRegistry';
import type { NodeDef } from '@/types';
import type { SidebarWidthPreset } from '@/core/theme/layoutProfiles';
import type { Guest } from '@/guest';
import { DEFAULT_SETTINGS, saveSettings } from '@/settings/port';

export const SIDEBAR_WIDTH_PRESETS: Record<SidebarWidthPreset, { defaultSize: string; minSize: string }> = {
  narrow:   { defaultSize: '18%', minSize: '160px' },
  standard: { defaultSize: '26%', minSize: '220px' },
  wide:     { defaultSize: '35%', minSize: '300px' },
};

/** Below this box width the details panel opens over the canvas instead of beside it. */
export const OVERLAY_BREAKPOINT_PX = 1100;

const SIDEBAR_WIDTH_OPTIONS: SidebarWidthPreset[] = ['narrow', 'standard', 'wide'];

export type NotificationState = { message: string; type: 'success' | 'error' };

interface UiState {
  rightPanelMode: 'details' | 'entities' | 'registry' | 'validation';
  setLeftPanelRef: (ref: RefObject<PanelImperativeHandle | null> | null) => void;
  setRightPanelRef: (ref: RefObject<PanelImperativeHandle | null> | null) => void;
  rightPanelCollapsed: boolean;
  leftPanelCollapsed: boolean;
  setRightPanelMode: (mode: 'details' | 'entities' | 'registry' | 'validation') => void;
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;
  openRightPanel: () => void;
  /** The workbench's box is narrower than OVERLAY_BREAKPOINT_PX, so the details panel opens over the canvas. Kept by watchBoxWidth. */
  rightPanelOverlay: boolean;
  /** Whether the details panel is open over the canvas, in overlay mode. */
  rightOverlayOpen: boolean;
  setRightOverlayOpen: (open: boolean) => void;
  sidebarWidthPreset: SidebarWidthPreset;
  setSidebarWidthPreset: (preset: SidebarWidthPreset) => void;
  cycleSidebarWidth: (direction?: 'forward' | 'backward') => void;
  detailPanelTab: 'properties' | 'notes' | 'codeRefs' | null;
  setDetailPanelTab: (tab: 'properties' | 'notes' | 'codeRefs' | null) => void;
  /** A file the app loads on demand failed to load: it was updated since this page opened (appUpdate.ts). */
  appUpdated: boolean;
  showStatusBar: boolean;
  toggleStatusBar: () => void;
  focusMode: boolean;
  preFocusPanelState: { leftWasCollapsed: boolean; rightWasCollapsed: boolean } | null;
  toggleFocusMode: () => void;
  resizeRightPanelByPercent: (delta: number) => void;
  showAppearanceDialog: boolean;
  openAppearanceDialog: () => void;
  closeAppearanceDialog: () => void;
  showTemplatePickerDialog: boolean;
  openTemplatePickerDialog: () => void;
  closeTemplatePickerDialog: () => void;
  showExportDialog: boolean;
  openExportDialog: () => void;
  closeExportDialog: () => void;
  showRegistryStatusDialog: boolean;
  openRegistryStatusDialog: () => void;
  closeRegistryStatusDialog: () => void;
  registryInitialTab: 'installed' | 'community';
  setRegistryInitialTab(tab: 'installed' | 'community'): void;
  openRegistryPanel(tab?: 'installed' | 'community'): void;
  openValidationPanel(): void;
  showInstallNodeDefDialog: boolean;
  pendingInstall: RemoteNodeDefSummary | null;
  openInstallNodeDefDialog: (summary: RemoteNodeDefSummary) => void;
  closeInstallNodeDefDialog: () => void;
  showCanvasKey: boolean;
  toggleCanvasKey: () => void;
  notification: NotificationState | null;
  setNotification(n: NotificationState): void;
  clearNotification(): void;
  showPublishNodeDefDialog: boolean;
  pendingPublish: NodeDef | null;
  openPublishNodeDefDialog(def: NodeDef): void;
  closePublishNodeDefDialog(): void;
}

// Ref objects stored outside Zustand state — we store the RefObject (not
// .current) so that .current is read at call time, after the panel library
// has initialized the imperative handle.
let leftPanelRef: RefObject<PanelImperativeHandle | null> | null = null;
let rightPanelRef: RefObject<PanelImperativeHandle | null> | null = null;

/**
 * Folds the toolbar away. It can fold only while `leftPanelCollapsed` says so (App.tsx), and the
 * panel library takes in a panel's new constraints as it renders, so that render happens first.
 */
function foldLeftPanel(handle: PanelImperativeHandle): void {
  flushSync(() => useUiStore.setState({ leftPanelCollapsed: true }));
  handle.collapse();
}

export const useUiStore = create<UiState>((set, get) => ({
  rightPanelMode: 'details',
  rightPanelCollapsed: DEFAULT_SETTINGS.rightPanelCollapsed,
  leftPanelCollapsed: DEFAULT_SETTINGS.leftPanelCollapsed,

  setLeftPanelRef: (ref) => { leftPanelRef = ref; },
  setRightPanelRef: (ref) => { rightPanelRef = ref; },
  setRightPanelMode: (mode) => set({ rightPanelMode: mode }),

  toggleLeftPanel: () => {
    const handle = leftPanelRef?.current;
    if (!handle) return;
    const wasCollapsed = handle.isCollapsed();
    if (wasCollapsed) {
      handle.expand();
      set({ leftPanelCollapsed: false });
    } else {
      foldLeftPanel(handle);
    }
    saveSettings({ leftPanelCollapsed: !wasCollapsed });
  },

  toggleRightPanel: () => {
    if (get().rightPanelOverlay) {
      set({ rightOverlayOpen: !get().rightOverlayOpen });
      return;
    }
    const handle = rightPanelRef?.current;
    if (!handle) return;
    const wasCollapsed = handle.isCollapsed();
    if (wasCollapsed) handle.expand(); else handle.collapse();
    set({ rightPanelCollapsed: !wasCollapsed });
    saveSettings({ rightPanelCollapsed: !wasCollapsed });
  },

  openRightPanel: () => {
    if (get().rightPanelOverlay) {
      set({ rightOverlayOpen: true });
      return;
    }
    rightPanelRef?.current?.expand();
    set({ rightPanelCollapsed: false });
  },

  rightPanelOverlay: false,
  rightOverlayOpen: false,
  setRightOverlayOpen: (open) => set({ rightOverlayOpen: open }),

  sidebarWidthPreset: DEFAULT_SETTINGS.sidebarWidth,

  setSidebarWidthPreset: (preset) => {
    set({ sidebarWidthPreset: preset });
    saveSettings({ sidebarWidth: preset });
    // Imperatively resize the right panel to the new preset size
    const handle = rightPanelRef?.current;
    if (handle) {
      if (handle.isCollapsed()) {
        handle.expand();
        set({ rightPanelCollapsed: false });
      }
      handle.resize(SIDEBAR_WIDTH_PRESETS[preset].defaultSize);
    }
  },

  cycleSidebarWidth: (direction = 'forward') => {
    const current = get().sidebarWidthPreset;
    const idx = SIDEBAR_WIDTH_OPTIONS.indexOf(current);
    const next = direction === 'forward'
      ? SIDEBAR_WIDTH_OPTIONS[(idx + 1) % SIDEBAR_WIDTH_OPTIONS.length]
      : SIDEBAR_WIDTH_OPTIONS[(idx - 1 + SIDEBAR_WIDTH_OPTIONS.length) % SIDEBAR_WIDTH_OPTIONS.length];
    get().setSidebarWidthPreset(next);
  },

  detailPanelTab: null,
  setDetailPanelTab: (tab) => set({ detailPanelTab: tab }),
  appUpdated: false,

  // --- Status bar visibility ---
  showStatusBar: DEFAULT_SETTINGS.showStatusBar,

  toggleStatusBar: () => {
    const next = !get().showStatusBar;
    set({ showStatusBar: next });
    saveSettings({ showStatusBar: next });
  },

  // --- Focus mode ---
  focusMode: false,
  preFocusPanelState: null,

  toggleFocusMode: () => {
    const { focusMode } = get();
    if (focusMode) {
      // Exiting focus mode — restore previous state
      const snapshot = get().preFocusPanelState;
      if (snapshot) {
        const leftHandle = leftPanelRef?.current;
        const rightHandle = rightPanelRef?.current;
        if (leftHandle) {
          if (snapshot.leftWasCollapsed) foldLeftPanel(leftHandle); else leftHandle.expand();
        }
        if (rightHandle) {
          if (snapshot.rightWasCollapsed) rightHandle.collapse(); else rightHandle.expand();
        }
        set({
          focusMode: false,
          preFocusPanelState: null,
          leftPanelCollapsed: snapshot.leftWasCollapsed,
          rightPanelCollapsed: snapshot.rightWasCollapsed,
        });
      } else {
        set({ focusMode: false, preFocusPanelState: null });
      }
    } else {
      // Entering focus mode — snapshot and collapse all
      const leftHandle = leftPanelRef?.current;
      const rightHandle = rightPanelRef?.current;
      const leftWasCollapsed = leftHandle?.isCollapsed() ?? false;
      // In overlay mode the details panel is not in the group: its fold is the user's last choice.
      const rightWasCollapsed = rightHandle?.isCollapsed() ?? get().rightPanelCollapsed;
      set({
        focusMode: true,
        preFocusPanelState: { leftWasCollapsed, rightWasCollapsed },
        rightOverlayOpen: false,
      });
      if (leftHandle && !leftWasCollapsed) foldLeftPanel(leftHandle);
      if (rightHandle && !rightWasCollapsed) rightHandle.collapse();
      set({ leftPanelCollapsed: true, rightPanelCollapsed: true });
    }
  },

  // --- Fine-grained panel resize ---
  resizeRightPanelByPercent: (delta: number) => {
    const handle = rightPanelRef?.current;
    if (!handle) return;
    if (handle.isCollapsed()) {
      handle.expand();
      set({ rightPanelCollapsed: false });
    }
    const currentSize = handle.getSize();
    const currentPct = currentSize.asPercentage;
    const newPct = Math.max(5, Math.min(40, currentPct + delta));
    handle.resize(`${newPct}%`);
  },

  showAppearanceDialog: false,
  openAppearanceDialog: () => set({ showAppearanceDialog: true }),
  closeAppearanceDialog: () => set({ showAppearanceDialog: false }),

  showTemplatePickerDialog: false,
  openTemplatePickerDialog: () => set({ showTemplatePickerDialog: true }),
  closeTemplatePickerDialog: () => set({ showTemplatePickerDialog: false }),

  showExportDialog: false,
  openExportDialog: () => set({ showExportDialog: true }),
  closeExportDialog: () => set({ showExportDialog: false }),

  showRegistryStatusDialog: false,
  openRegistryStatusDialog: () => set({ showRegistryStatusDialog: true }),
  // The dialog's status line goes with it, so its message can't resurface in the Registry panel.
  closeRegistryStatusDialog: () => set({ showRegistryStatusDialog: false, notification: null }),
  registryInitialTab: 'installed',
  setRegistryInitialTab: (tab) => set({ registryInitialTab: tab }),
  openRegistryPanel: (tab?: 'installed' | 'community') => {
    get().openRightPanel();
    set({ rightPanelMode: 'registry' });
    if (tab) {
      set({ registryInitialTab: tab });
    } else {
      set({ registryInitialTab: 'installed' });  // reset any stale hint
    }
  },

  openValidationPanel: () => {
    get().openRightPanel();
    set({ rightPanelMode: 'validation' });
  },

  showInstallNodeDefDialog: false,
  pendingInstall: null,
  openInstallNodeDefDialog: (summary) => set({ showInstallNodeDefDialog: true, pendingInstall: summary }),
  closeInstallNodeDefDialog: () => set({ showInstallNodeDefDialog: false, pendingInstall: null }),

  showCanvasKey: false,
  toggleCanvasKey: () => set((s) => ({ showCanvasKey: !s.showCanvasKey })),

  notification: null,
  setNotification: (n) => set({ notification: n }),
  clearNotification: () => set({ notification: null }),

  showPublishNodeDefDialog: false,
  pendingPublish: null,
  openPublishNodeDefDialog: (def) => set({ showPublishNodeDefDialog: true, pendingPublish: def }),
  closePublishNodeDefDialog: () => set({ showPublishNodeDefDialog: false, pendingPublish: null }),
}));

// Expose for E2E tests
if (typeof window !== 'undefined') {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).__archcanvas_uiStore__ = useUiStore;
}

/**
 * Keeps `rightPanelOverlay` to the box's width (the window's, on the website), from now until the returned function is called.
 *
 * Crossing the breakpoint adds the details panel to the panel group or takes it out. The group
 * lays out a set of panels as it last had it, or from the panels' default sizes when it never had
 * it, so the panels the user folded are folded again once it has. The panel over the canvas
 * decides afresh whether to open (RightPanelOverlay).
 */
export function watchBoxWidth(guest: Guest): () => void {
  const overlayNow = () => guest.rect().width < OVERLAY_BREAKPOINT_PX;
  useUiStore.setState({ rightPanelOverlay: overlayNow() });
  const onResize = () => {
    const overlay = overlayNow();
    if (overlay === useUiStore.getState().rightPanelOverlay) return;
    flushSync(() => useUiStore.setState({ rightPanelOverlay: overlay, rightOverlayOpen: false }));
    const { leftPanelCollapsed, rightPanelCollapsed } = useUiStore.getState();
    const left = leftPanelRef?.current;
    if (left && leftPanelCollapsed) left.collapse();
    const right = rightPanelRef?.current;
    if (right && right.isCollapsed() !== rightPanelCollapsed) {
      if (rightPanelCollapsed) right.collapse(); else right.expand();
    }
  };
  return guest.watchSize(onResize);
}

// For testing: allow resetting module-level refs
export function _resetPanelRefs() {
  leftPanelRef = null;
  rightPanelRef = null;
}
