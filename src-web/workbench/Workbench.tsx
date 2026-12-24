import { useEffect, useLayoutEffect, useRef } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import { ReactFlowProvider } from "@xyflow/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { TopMenubar } from "@/components/layout/TopMenubar";
import { LeftToolbar } from "@/components/layout/LeftToolbar";
import { RightPanel, RightPanelOverlay } from "@/components/layout/RightPanel";
import { StatusBar } from "@/components/layout/StatusBar";
import { ExtendsBanner } from "@/components/layout/ExtendsBanner";
import { DiskChangeBanner } from "@/components/layout/DiskChangeBanner";
import { AppUpdatedBanner } from "@/components/layout/AppUpdatedBanner";
import { FileErrorBanner } from "@/components/layout/FileErrorBanner";
import { Canvas } from "@/components/canvas/Canvas";
import { useUiStore, SIDEBAR_WIDTH_PRESETS } from '@/store/uiStore';
import { saveSettings } from '@/settings/port';
import { AppearanceDialog } from '@/components/AppearanceDialog';
import { ExportDialog } from '@/components/ExportDialog';

/**
 * The workbench: the menubar, the banners, the panels around the canvas, the status bar, and the dialogs the
 * workbench opens itself. It mounts when a project is open, and fills its parent.
 *
 * Its mounter must, outside this component:
 * - run `watchBoxWidth(guest)` before the first render, so a narrow box mounts straight into overlay mode;
 * - call `useAppKeyboard()`, so the shortcuts work.
 * On the website that is `App`; in a host page it is the component shell.
 *
 * Key it on the session: a swap then re-registers the panel refs and re-applies the stored panel collapse.
 */
export function Workbench() {
  const leftPanelRef = useRef<PanelImperativeHandle>(null);
  const rightPanelRef = useRef<PanelImperativeHandle>(null);

  useEffect(() => {
    // Pass ref objects (not .current) so the store reads .current at call
    // time — the panel library sets .current asynchronously after mount.
    useUiStore.getState().setLeftPanelRef(leftPanelRef);
    useUiStore.getState().setRightPanelRef(rightPanelRef);

    return () => {
      useUiStore.getState().setLeftPanelRef(null);
      useUiStore.getState().setRightPanelRef(null);
    };
  }, []);

  // The panels mount with the workbench. Their saved collapse state is applied as they mount, before the first
  // paint, so the canvas never changes width after it has been framed. This runs before the panels' first
  // onResize, which would otherwise record them as expanded.
  useLayoutEffect(() => {
    const { leftPanelCollapsed, rightPanelCollapsed } = useUiStore.getState();
    if (leftPanelCollapsed) leftPanelRef.current?.collapse();
    if (rightPanelCollapsed) rightPanelRef.current?.collapse();
  }, []);

  // Sidebar width preset — read from store for dynamic panel sizing
  const sidebarWidthPreset = useUiStore((s) => s.sidebarWidthPreset);
  const sidebarPresetConfig = SIDEBAR_WIDTH_PRESETS[sidebarWidthPreset];

  // Status bar visibility
  const showStatusBar = useUiStore((s) => s.showStatusBar);

  const leftPanelCollapsed = useUiStore((s) => s.leftPanelCollapsed);
  const rightPanelOverlay = useUiStore((s) => s.rightPanelOverlay);

  return (
    <TooltipProvider delayDuration={300}>
      <ReactFlowProvider>
        <div className="flex h-full flex-col">
          <TopMenubar />
          <AppUpdatedBanner />
          <FileErrorBanner />
          <ExtendsBanner />
          <DiskChangeBanner />
          {/* Named panels: the group remembers the layout of each set of panels it has had, so the
              details panel comes back from overlay mode as it was. */}
          <ResizablePanelGroup orientation="horizontal" className="flex-1">
            <ResizablePanel
              id="workbench-toolbar"
              panelRef={leftPanelRef}
              defaultSize="4%"
              minSize="48px"
              maxSize="12%"
              // Foldable only while the user has it folded (uiStore.toggleLeftPanel). When the panels'
              // pixel minimums don't fit the window, the group takes the room from the panels in
              // order, toolbar first, and folds a foldable panel shut rather than take it below its minimum.
              collapsible={leftPanelCollapsed}
              collapsedSize="0px"
              onResize={() => {
                const collapsed = leftPanelRef.current?.isCollapsed() ?? false;
                const prev = useUiStore.getState().leftPanelCollapsed;
                useUiStore.setState({ leftPanelCollapsed: collapsed });
                if (collapsed !== prev) {
                  saveSettings({ leftPanelCollapsed: collapsed });
                }
              }}
            >
              <LeftToolbar />
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="workbench-canvas" defaultSize="74%" className="relative">
              <Canvas />
              {rightPanelOverlay && <RightPanelOverlay />}
            </ResizablePanel>
            {!rightPanelOverlay && (
              <>
                <ResizableHandle />
                <ResizablePanel
                  id="workbench-details"
                  panelRef={rightPanelRef}
                  defaultSize={sidebarPresetConfig.defaultSize}
                  minSize={sidebarPresetConfig.minSize}
                  maxSize="40%"
                  collapsible
                  collapsedSize="28px"
                  onResize={() => {
                    const collapsed = rightPanelRef.current?.isCollapsed() ?? false;
                    const prev = useUiStore.getState().rightPanelCollapsed;
                    useUiStore.setState({ rightPanelCollapsed: collapsed });
                    if (collapsed !== prev) {
                      saveSettings({ rightPanelCollapsed: collapsed });
                    }
                  }}
                >
                  <RightPanel />
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
          {showStatusBar && <StatusBar />}
          <AppearanceDialog />
          <ExportDialog />
        </div>
      </ReactFlowProvider>
    </TooltipProvider>
  );
}
