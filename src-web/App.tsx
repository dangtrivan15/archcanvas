import { enablePatches } from 'immer';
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
import { ProjectGate } from "@/components/layout/ProjectGate";
import { AppUpdatedBanner } from "@/components/layout/AppUpdatedBanner";
import { FileErrorBanner } from "@/components/layout/FileErrorBanner";
import { CopyFolderInput } from "@/components/layout/CopyFolderInput";
import { ReplaceCopyDialog } from "@/components/layout/ReplaceCopyDialog";
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { Canvas } from "@/components/canvas/Canvas";
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { useRegistryStore } from '@/store/registryStore';
import { startRegistryService } from '@/shell/registryService';
import { useFileStore } from '@/store/fileStore';
import { watchProjectFiles, watchProjectTypes } from '@/store/diskSyncWatch';
import { useUiStore, SIDEBAR_WIDTH_PRESETS, persistPanelLayout, watchWindowWidth } from '@/store/uiStore';
import { subscribeValidationAutoRun } from '@/store/validationStore';
import { AppearanceDialog } from '@/components/AppearanceDialog';
import { TemplatePickerDialogWrapper } from '@/components/templates/TemplatePickerDialogWrapper';
import { ExportDialog } from '@/components/ExportDialog';
import { RegistryStatusDialog } from '@/components/RegistryStatusDialog';
import { InstallNodeDefDialog } from '@/components/InstallNodeDefDialog';
import { PublishNodeDefDialog } from '@/components/PublishNodeDefDialog';
import { useAuthStore } from '@/store/authStore';
import { forgetAiKeys } from '@/core/forgetAiKeys';
import '@/store/themeStore'; // side-effect: applies theme on import

enablePatches();

export function App() {
  const leftPanelRef = useRef<PanelImperativeHandle>(null);
  const rightPanelRef = useRef<PanelImperativeHandle>(null);

  // C10: App-level keyboard shortcuts (Cmd+S, Cmd+O, Cmd+Shift+S)
  useAppKeyboard();

  // Project gate: check if a filesystem is bound
  const fs = useFileStore((s) => s.fs);
  const status = useFileStore((s) => s.status);

  // C8.2: Reactive document title — "● {name} — ArchCanvas" when dirty
  const projectName = useFileStore(
    (s) => s.project?.root.data.project?.name ?? null,
  );
  const dirtyCanvases = useFileStore((s) => s.dirtyCanvases);
  const isDirty = dirtyCanvases.size > 0;

  useEffect(() => {
    if (!projectName) {
      document.title = 'ArchCanvas';
    } else if (isDirty) {
      document.title = `\u25CF ${projectName} \u2014 ArchCanvas`;
    } else {
      document.title = `${projectName} \u2014 ArchCanvas`;
    }
  }, [projectName, isDirty]);

  // C9.7: beforeunload — trigger native browser dialog when dirty
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (useFileStore.getState().isDirty()) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  useEffect(() => {
    // Fast startup: builtins only (no fs needed)
    useRegistryStore.getState().initialize();
    // The registry status poll, and each project's registry follow-up work.
    const stopRegistryService = startRegistryService();

    const unwatchProjectFiles = watchProjectFiles();
    // Opening a project loads its own types (fileStore.loadProject); once it is open, watch them.
    const unwatchProjectTypes = watchProjectTypes();

    return () => {
      unwatchProjectTypes();
      unwatchProjectFiles();
      stopRegistryService();
    };
  }, []);

  // Earlier versions kept per-provider API keys in localStorage; drop them.
  useEffect(() => {
    forgetAiKeys();
  }, []);

  useEffect(() => subscribeValidationAutoRun(), []);

  // Hydrate auth state from localStorage on app start
  useEffect(() => {
    useAuthStore.getState()._hydrate();
  }, []);

  // Auto-open the registry panel (community tab) when URL contains ?nodedef=
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('nodedef')) {
      useUiStore.getState().openRegistryPanel();
    }
  }, []);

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

  // Below OVERLAY_BREAKPOINT_PX the details panel opens over the canvas. Known before the panels mount.
  useLayoutEffect(() => watchWindowWidth(), []);

  // The panels mount only once a project is open, after the gate. Their saved collapse
  // state is applied as they mount, before the first paint, so the canvas never changes
  // width after it has been framed. This runs before the panels' first onResize, which
  // would otherwise record them as expanded.
  const workspaceShown = !!fs && status !== 'needs_onboarding' && status !== 'error' && status !== 'loading';
  useLayoutEffect(() => {
    if (!workspaceShown) return;
    const { leftPanelCollapsed, rightPanelCollapsed } = useUiStore.getState();
    if (leftPanelCollapsed) leftPanelRef.current?.collapse();
    if (rightPanelCollapsed) rightPanelRef.current?.collapse();
  }, [workspaceShown]);

  // Sidebar width preset — read from store for dynamic panel sizing
  const sidebarWidthPreset = useUiStore((s) => s.sidebarWidthPreset);
  const sidebarPresetConfig = SIDEBAR_WIDTH_PRESETS[sidebarWidthPreset];

  // Status bar visibility
  const showStatusBar = useUiStore((s) => s.showStatusBar);

  const leftPanelCollapsed = useUiStore((s) => s.leftPanelCollapsed);
  const rightPanelOverlay = useUiStore((s) => s.rightPanelOverlay);

  // If no filesystem is bound, show the project gate
  if (!fs) {
    return <ProjectGate />;
  }

  // If the project directory is empty, show the onboarding wizard
  if (status === 'needs_onboarding') {
    return <OnboardingWizard />;
  }

  // Error or loading with fs set (e.g., completeOnboarding → openProject failure)
  // — route back to ProjectGate which handles both states (error banner, loading text)
  if (status === 'error' || status === 'loading') {
    return <ProjectGate />;
  }

  return (
    <TooltipProvider delayDuration={300}>
      <ReactFlowProvider>
        <div className="flex h-screen flex-col">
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
                  persistPanelLayout({ leftCollapsed: collapsed });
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
                      persistPanelLayout({ rightCollapsed: collapsed });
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
          <TemplatePickerDialogWrapper />
          <ExportDialog />
          <RegistryStatusDialog />
          <InstallNodeDefDialog />
          <PublishNodeDefDialog />
          {/* Open… and ⌘O without folder access, with a project open */}
          <CopyFolderInput />
          <ReplaceCopyDialog />
        </div>
      </ReactFlowProvider>
    </TooltipProvider>
  );
}
