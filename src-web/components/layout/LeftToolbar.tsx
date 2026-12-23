import { useState, useRef, useCallback, useEffect } from 'react';
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  MousePointer2,
  Hand,
  Square,
  Search,
  Undo2,
  Redo2,
  LayoutGrid,
  Library,
  GitCompareArrows,
  Shapes,
  Sun,
  Moon,
  Monitor,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { spring } from "@/lib/motion";
import { useHistoryStore } from "@/store/historyStore";
import { useToolStore } from "@/store/toolStore";
import type { ToolMode } from "@/store/toolStore";
import { useUiStore } from "@/store/uiStore";
import { useRegistryStore, computeEffectiveUpdateCount } from '@/store/registryStore';
import { useRegistryStatusStore } from '@/shell/registryService';
import { useThemeStore } from "@/store/themeStore";
import { useFileStore } from "@/store/fileStore";
import { useProjectWritable } from "@/store/editGate";
import { useDiffStore } from "@/store/diffStore";
import { useSession } from "@/session";
import { toggleDiffOverlay, refreshDiffAvailability } from "@/session/gitDiff";
import { useThemeToggler } from "@/components/ui/theme-toggler";
import { NodeTypeOverlay } from "@/components/layout/NodeTypeOverlay";

export function LeftToolbar() {
  const activeMode = useToolStore((s) => s.mode);
  const rightPanelMode = useUiStore((s) => s.rightPanelMode);
  const availableUpdates = useRegistryStore((s) => s.availableUpdates);
  const pinnedVersions = useRegistryStatusStore((s) => s.pinnedVersions);
  const effectiveUpdateCount = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);
  const diffEnabled = useDiffStore((s) => s.enabled);
  const diffAvailable = useDiffStore((s) => s.available);
  const session = useSession();
  const fs = useFileStore((s) => s.fs);
  const writable = useProjectWritable();
  const canvasKeyVisible = useUiStore((s) => s.showCanvasKey);
  const themeMode = useThemeStore((s) => s.mode);
  const resolvedMode = useThemeStore((s) => s.getResolvedMode());
  const themeIcon = themeMode === 'system' ? Monitor : resolvedMode === 'dark' ? Moon : Sun;
  const themeLabel = themeMode === 'system' ? 'System (auto)' : themeMode === 'dark' ? 'Dark mode' : 'Light mode';
  const prefersReduced = useReducedMotion();
  const { toggleTheme } = useThemeToggler('ltr');

  // ---------------------------------------------------------------------------
  // Overlay hover/pin state
  // ---------------------------------------------------------------------------
  const [overlayVisible, setOverlayVisible] = useState(false);
  const [pinned, setPinned] = useState(false);
  const hoverTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHoverTimeout = useCallback(() => {
    if (hoverTimeout.current) {
      clearTimeout(hoverTimeout.current);
      hoverTimeout.current = null;
    }
  }, []);

  const handleMouseEnter = useCallback(() => {
    clearHoverTimeout();
    setOverlayVisible(true);
  }, [clearHoverTimeout]);

  const handleMouseLeave = useCallback(() => {
    clearHoverTimeout();
    hoverTimeout.current = setTimeout(() => {
      if (!pinned) setOverlayVisible(false);
    }, 150);
  }, [clearHoverTimeout, pinned]);

  const handlePin = useCallback((value: boolean) => {
    setPinned(value);
    if (value) setOverlayVisible(true);
  }, []);

  const handleAddNodeClick = useCallback(() => {
    if (pinned) {
      setPinned(false);
      setOverlayVisible(false);
    } else {
      setPinned(true);
      setOverlayVisible(true);
    }
  }, [pinned]);

  // Close overlay on Escape
  useEffect(() => {
    if (!pinned) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setPinned(false);
        setOverlayVisible(false);
      }
    };
    window.addEventListener('keydown', handler, { capture: true });
    return () => window.removeEventListener('keydown', handler, { capture: true });
  }, [pinned]);

  // Close overlay on click-outside
  useEffect(() => {
    if (!pinned) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-testid="node-type-overlay"]') &&
          !target.closest('[aria-label*="Add Node"]')) {
        setPinned(false);
        setOverlayVisible(false);
      }
    };
    window.addEventListener('click', handler);
    return () => window.removeEventListener('click', handler);
  }, [pinned]);

  // Recompute git-diff availability whenever the bound filesystem changes
  // (project open/close/switch) so the Diff Overlay control stays in sync
  // with whether a `.git` directory is actually exposed.
  useEffect(() => {
    void refreshDiffAvailability(session);
  }, [fs, session]);

  // ---------------------------------------------------------------------------
  // Tool definitions
  // ---------------------------------------------------------------------------
  const tools: Array<{
    icon: typeof MousePointer2;
    label: string;
    shortcut: string;
    mode?: ToolMode;
    active?: boolean;
    badge?: number;
    tooltipSide?: 'right' | 'top';
    /** Changes the project, so a view-only project doesn't show it. */
    edits?: boolean;
    onClick?: () => void;
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
  }> = [
    {
      icon: MousePointer2,
      label: "Select",
      shortcut: "V",
      mode: 'select',
      onClick: () => useToolStore.getState().setMode('select'),
    },
    {
      icon: Hand,
      label: "Pan",
      shortcut: "H",
      mode: 'pan',
      onClick: () => useToolStore.getState().setMode('pan'),
    },
    {
      icon: Square,
      label: "Add Node",
      edits: true,
      shortcut: "N",
      tooltipSide: 'top',
      onClick: handleAddNodeClick,
      onMouseEnter: handleMouseEnter,
      onMouseLeave: handleMouseLeave,
    },
    {
      icon: Search,
      label: "Search",
      shortcut: "⌘K",
      onClick: () => window.dispatchEvent(new CustomEvent('archcanvas:open-palette')),
    },
    {
      icon: Library,
      label: "Open Registry",
      shortcut: "⌘⇧R",
      active: rightPanelMode === 'registry',
      badge: effectiveUpdateCount > 0 ? effectiveUpdateCount : undefined,
      onClick: () => useUiStore.getState().openRegistryPanel(),
    },
    {
      icon: LayoutGrid,
      label: "Auto Layout",
      edits: true,
      shortcut: "⌘⇧L",
      onClick: () => window.dispatchEvent(new CustomEvent('archcanvas:auto-layout')),
    },
    {
      icon: Undo2,
      label: "Undo",
      edits: true,
      shortcut: "⌘Z",
      onClick: () => useHistoryStore.getState().undo(),
    },
    {
      icon: Redo2,
      label: "Redo",
      edits: true,
      shortcut: "⇧⌘Z",
      onClick: () => useHistoryStore.getState().redo(),
    },
    // Hidden entirely (not just disabled) when no git repo is exposed —
    // see refreshDiffAvailability() above.
    ...(diffAvailable
      ? [
          {
            icon: GitCompareArrows,
            label: "Diff Overlay",
            shortcut: "⌘⇧D",
            active: diffEnabled,
            onClick: () => toggleDiffOverlay(session),
          },
        ]
      : []),
    {
      icon: Shapes,
      label: "Key",
      shortcut: '',
      active: canvasKeyVisible,
      onClick: () => useUiStore.getState().toggleCanvasKey(),
    },
    {
      icon: themeIcon,
      label: themeLabel,
      shortcut: '',
      onClick: () => {
        const { mode } = useThemeStore.getState();
        const next = mode === 'light' ? 'dark' : mode === 'dark' ? 'system' : 'light';
        toggleTheme(next);
      },
    },
  ];

  const visibleTools = writable ? tools : tools.filter((t) => !t.edits);

  const toolbarRef = useRef<HTMLDivElement>(null);

  return (
    <div ref={toolbarRef} data-testid="left-toolbar" className="relative h-full">
      <ScrollArea className="h-full">
        <div className="flex flex-col items-center gap-1 p-2">
          {visibleTools.map(({ icon: Icon, label, shortcut, mode, active, badge, tooltipSide, onClick, onMouseEnter, onMouseLeave }) => {
            const isActive = active || (mode && activeMode === mode);

            return (
              <Tooltip key={label}>
                <TooltipTrigger asChild>
                  <button
                    aria-label={shortcut ? `${label} (${shortcut})` : label}
                    data-active={isActive ? "true" : undefined}
                    className="toolbar-button relative flex items-center justify-center rounded-md text-muted-foreground pressable-icon hover:bg-accent hover:text-accent-foreground"
                    style={{ width: 'var(--toolbar-button-size, 36px)', height: 'var(--toolbar-button-size, 36px)' }}
                    onClick={onClick}
                    onMouseEnter={onMouseEnter}
                    onMouseLeave={onMouseLeave}
                  >
                    {isActive && (mode ? (
                      <motion.div
                        layoutId={prefersReduced ? undefined : "toolbar-mode-indicator"}
                        className="absolute inset-0 rounded-md bg-accent"
                        transition={spring.snappy}
                      />
                    ) : (
                      <div className="absolute inset-0 rounded-md bg-accent" />
                    ))}
                    <Icon className="relative z-10 h-4 w-4" style={isActive ? { color: 'var(--color-accent-foreground)' } : undefined} />
                    {badge !== undefined && badge > 0 && (
                      <span className="absolute -top-1 -right-1 z-20 flex h-4 w-4 items-center justify-center rounded-full bg-warning text-[9px] font-bold text-warning-foreground ring-1 ring-warning-border">
                        {badge}
                      </span>
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side={tooltipSide ?? "right"}>
                  {shortcut ? `${label} (${shortcut})` : label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </ScrollArea>
      <NodeTypeOverlay
        visible={writable && overlayVisible}
        pinned={pinned}
        anchorRef={toolbarRef}
        onPin={handlePin}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      />
    </div>
  );
}
