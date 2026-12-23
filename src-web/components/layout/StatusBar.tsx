import { useShallow } from "zustand/react/shallow";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useSession } from "@/session";
import { useFileStore } from "@/store/fileStore";
import { useCombined } from "@/store/combinedCanvas";
import { useNavigationStore } from "@/store/navigationStore";
import { useCanvasStore } from "@/store/canvasStore";
import { useDiskSyncStore } from "@/store/diskSyncStore";
import { unloadableRefs } from "@/store/diskSyncRefs";
import { useDiffStore } from "@/store/diffStore";
import { useRegistryStore, computeEffectiveUpdateCount } from "@/store/registryStore";
import { useRegistryStatusStore } from "@/shell/registryService";
import { usePinActionStore } from "@/store/pinActionStore";
import { useUiStore } from "@/store/uiStore";
import { useValidationStore } from "@/store/validationStore";
import { useAuthStore } from '@/store/authStore';
import { isKeycloakConfigured } from '@/core/auth/config';
import { useThemeStore } from "@/store/themeStore";
import type { StatusBarDensity } from "@/core/theme/layoutProfiles";
import { ExtendsIndicator } from "@/components/layout/ExtendsIndicator";
import { Layers, AlertTriangle, ArrowLeftRight } from "lucide-react";
import { duration, ease } from "@/lib/motion";
import { version } from '../../../package.json';

/** Per-density visual configuration for the status bar. */
const DENSITY_CONFIG: Record<StatusBarDensity, {
  height: string;
  text: string;
  px: string;
  gap: string;
}> = {
  compact:     { height: 'h-5',  text: 'text-[10px]', px: 'px-2',   gap: 'gap-2' },
  comfortable: { height: 'h-6',  text: 'text-xs',     px: 'px-3',   gap: 'gap-3' },
  expanded:    { height: 'h-8',  text: 'text-[13px]', px: 'px-3.5', gap: 'gap-3.5' },
};

export function StatusBar() {
  const session = useSession();
  const currentCanvasId = useNavigationStore((s) => s.currentCanvasId);
  const breadcrumb = useNavigationStore((s) => s.breadcrumb);
  const dirtyCanvases = useFileStore((s) => s.dirtyCanvases);
  const getCanvas = useFileStore((s) => s.getCanvas);
  const projectFilePath = useFileStore((s) => s.project?.root.filePath ?? null);
  const extendsBase = useFileStore((s) => s.extendsBase);
  const fileName = projectFilePath ? projectFilePath.split('/').pop() : null;
  const prefersReduced = useReducedMotion();
  const density = useThemeStore((s) => s.statusBarDensity);
  const dc = DENSITY_CONFIG[density];

  const selectedNodeCount = useCanvasStore((s) => s.selectedNodeIds.size);
  const selectedEdgeCount = useCanvasStore((s) => s.selectedEdgeKeys.size);
  const selectionCount = selectedNodeCount + selectedEdgeCount;
  const layoutError = useCanvasStore((s) => s.layoutError);
  const writeError = useCanvasStore((s) => s.writeError);
  const pinError = usePinActionStore((s) => s.error);
  const dismissPinError = usePinActionStore((s) => s.dismiss);

  // Registry metadata
  const builtinCount = useRegistryStore((s) => s.builtinCount);
  const projectLocalCount = useRegistryStore((s) => s.projectLocalCount);
  const hasOverrides = useRegistryStore((s) => s.overrides.length > 0);
  const hasErrors = useRegistryStore((s) => s.loadErrors.length > 0);
  const availableUpdates = useRegistryStore((s) => s.availableUpdates);
  const pinnedVersions = useRegistryStatusStore((s) => s.pinnedVersions);
  const effectiveUpdateCount = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);
  const remoteStatus = useRegistryStatusStore((s) => s.remoteStatus);
  const communityTotalCount = useRegistryStatusStore((s) => s.communityTotalCount);
  const openRegistryPanel = useUiStore((s) => s.openRegistryPanel);
  const openValidationPanel = useUiStore((s) => s.openValidationPanel);
  const validationSummary = useValidationStore((s) => s.report?.summary);
  const { isAuthenticated, username } = useAuthStore();
  const keycloakEnabled = isKeycloakConfigured();

  // Diff overlay state
  const diffEnabled = useDiffStore((s) => s.enabled);
  const diffBaseRef = useDiffStore((s) => s.baseRef);
  const diffSummary = useDiffStore((s) => s.projectDiff?.summary);
  const diffError = useDiffStore((s) => s.error);
  const diffLoading = useDiffStore((s) => s.loading);

  // Files elsewhere in the project that changed on disk or cannot be loaded
  const otherDiskIds = useDiskSyncStore(
    useShallow((s) =>
      [...new Set([...s.conflicts.keys(), ...s.readOnly.keys()])].filter((id) => id !== currentCanvasId),
    ),
  );
  // Subsystems elsewhere whose file is missing or broken, so they aren't loaded at all
  const unloadableIds = useFileStore(
    useShallow((s) =>
      s.project ? unloadableRefs(s.project).map((r) => r.id).filter((id) => id !== currentCanvasId) : [],
    ),
  );
  const navigateTo = useNavigationStore((s) => s.navigateTo);

  const shown = useCombined(currentCanvasId)?.canvas ?? getCanvas(currentCanvasId)?.data;
  const nodeCount = shown?.nodes?.length ?? 0;
  const edgeCount = shown?.edges?.length ?? 0;

  const scopeName = breadcrumb[breadcrumb.length - 1]?.displayName ?? 'Root';
  const isDirty = dirtyCanvases.size > 0;

  return (
    <div
      data-testid="status-bar"
      className={`flex items-center justify-between border-t border-border bg-background text-muted-foreground ${dc.height} ${dc.text} ${dc.px}`}
    >
      <div className={`flex items-center ${dc.gap}`}>
        <span>ArchCanvas v{version}</span>
        {fileName && (
          <span>{fileName}</span>
        )}
        {isDirty && (
          <span className="rounded bg-warning px-1.5 py-0.5 text-warning-foreground font-medium">
            Modified
          </span>
        )}
      </div>
      <div className={`flex items-center ${dc.gap}`}>
        {extendsBase && <ExtendsIndicator />}
        {otherDiskIds.length > 0 && (
          <button
            data-testid="disk-changes-indicator"
            onClick={() => navigateTo(otherDiskIds[0])}
            className="rounded bg-warning px-1.5 py-0.5 text-warning-foreground font-medium hover:ring-1 hover:ring-inset hover:ring-current pressable cursor-pointer"
          >
            {otherDiskIds.length} {otherDiskIds.length === 1 ? 'file' : 'files'} changed on disk
          </button>
        )}
        {unloadableIds.length > 0 && (
          <button
            data-testid="unloadable-files-indicator"
            onClick={() => navigateTo(unloadableIds[0])}
            className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-medium hover:ring-1 hover:ring-inset hover:ring-current pressable cursor-pointer"
          >
            {unloadableIds.length} {unloadableIds.length === 1 ? 'file' : 'files'} can&apos;t be loaded
          </button>
        )}
        <AnimatePresence>
          {diffError && !diffEnabled && (
            <motion.span
              data-testid="diff-error"
              initial={prefersReduced ? false : { opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={prefersReduced ? undefined : { opacity: 0, scale: 0.95 }}
              transition={{ duration: duration.normal, ease: ease.out }}
              className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-medium cursor-help"
              title={diffError}
            >
              Diff failed
            </motion.span>
          )}
        </AnimatePresence>
        {diffEnabled && (
          <span
            data-testid="diff-indicator"
            className={`rounded px-1.5 py-0.5 font-medium ${diffError ? 'bg-destructive/10 text-destructive cursor-help' : 'bg-success text-success-foreground'}`}
            title={diffError ?? undefined}
          >
            {diffLoading ? 'Diffing\u2026' : diffError ? 'Diff error' : (() => {
              if (!diffSummary) return `Diff: ${diffBaseRef}`;
              const total =
                diffSummary.nodesAdded + diffSummary.nodesRemoved + diffSummary.nodesModified +
                diffSummary.edgesAdded + diffSummary.edgesRemoved + diffSummary.edgesModified;
              if (total === 0) return `No changes vs ${diffBaseRef}`;
              const parts: string[] = [];
              if (diffSummary.nodesAdded > 0) parts.push(`+${diffSummary.nodesAdded}`);
              if (diffSummary.nodesRemoved > 0) parts.push(`−${diffSummary.nodesRemoved}`);
              if (diffSummary.nodesModified > 0) parts.push(`~${diffSummary.nodesModified}`);
              return `Diff: ${parts.join(' ')} vs ${diffBaseRef}`;
            })()}
          </span>
        )}
        <AnimatePresence>
          {layoutError && (
            <motion.span
              data-testid="layout-error"
              initial={prefersReduced ? false : { opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={prefersReduced ? undefined : { opacity: 0, scale: 0.95 }}
              transition={{ duration: duration.normal, ease: ease.out }}
              className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-medium cursor-help"
              title={layoutError}
            >
              Layout failed
            </motion.span>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {pinError && (
            <motion.button
              type="button"
              data-testid="pin-update-error"
              initial={prefersReduced ? false : { opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={prefersReduced ? undefined : { opacity: 0, scale: 0.95 }}
              transition={{ duration: duration.normal, ease: ease.out }}
              className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-medium cursor-pointer"
              title={pinError}
              onClick={dismissPinError}
            >
              Update failed
            </motion.button>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {writeError && (
            <motion.button
              type="button"
              data-testid="write-error"
              initial={prefersReduced ? false : { opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={prefersReduced ? undefined : { opacity: 0, scale: 0.95 }}
              transition={{ duration: duration.normal, ease: ease.out }}
              className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-medium cursor-pointer"
              title={writeError}
              onClick={() => session.canvas.getState().setWriteError(null)}
            >
              Not saved
            </motion.button>
          )}
        </AnimatePresence>
        {selectionCount > 0 && (
          <span
            data-testid="selection-count"
            className="rounded-full bg-info px-1.5 py-0.5 text-info-foreground font-medium"
          >
            {selectionCount} selected
          </span>
        )}
        <AnimatePresence>
          {validationSummary && validationSummary.error + validationSummary.critical + validationSummary.warning > 0 && (
            <motion.button
              data-testid="validation-indicator"
              onClick={openValidationPanel}
              initial={prefersReduced ? false : { opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={prefersReduced ? undefined : { opacity: 0, scale: 0.95 }}
              transition={{ duration: duration.normal, ease: ease.out }}
              className={`rounded px-1.5 py-0.5 font-medium pressable cursor-pointer ${
                validationSummary.error + validationSummary.critical > 0
                  ? 'bg-destructive/10 text-destructive hover:ring-1 hover:ring-inset hover:ring-current'
                  : 'bg-warning text-warning-foreground hover:ring-1 hover:ring-inset hover:ring-current'
              }`}
            >
              {validationSummary.error + validationSummary.critical + validationSummary.warning} architecture {validationSummary.error + validationSummary.critical + validationSummary.warning === 1 ? 'issue' : 'issues'}
            </motion.button>
          )}
        </AnimatePresence>
        <button
          data-testid="registry-indicator"
          onClick={() => openRegistryPanel()}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent/50 pressable cursor-pointer"
          title={`${builtinCount} built-in${projectLocalCount > 0 ? ` + ${projectLocalCount} project` : ''} types`}
        >
          <Layers className="size-3" />
          <span
            data-testid="registry-status-dot"
            className={`inline-block w-2 h-2 rounded-full ${
              remoteStatus === 'online' ? 'bg-success-foreground' :
              remoteStatus === 'offline' ? 'bg-destructive' :
              remoteStatus === 'checking' ? 'bg-warning-foreground' :
              'bg-muted-foreground'
            }`}
          />
          <span>{builtinCount}{projectLocalCount > 0 && ` + ${projectLocalCount}`} types</span>
          {remoteStatus === 'online' && communityTotalCount > 0 && (
            <span>· {communityTotalCount} community</span>
          )}
          {hasOverrides && <ArrowLeftRight className="size-3 text-warning-foreground" />}
          {hasErrors && <AlertTriangle className="size-3 text-destructive" />}
          <AnimatePresence>
            {effectiveUpdateCount > 0 && (
              <motion.span
                data-testid="nodedef-updates-badge"
                initial={prefersReduced ? false : { opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={prefersReduced ? undefined : { opacity: 0, scale: 0.95 }}
                transition={{ duration: duration.normal, ease: ease.out }}
                className="rounded bg-warning px-1 py-0.5 text-warning-foreground font-medium"
                title="Community NodeDef updates available"
              >
                Updates ({effectiveUpdateCount})
              </motion.span>
            )}
          </AnimatePresence>
        </button>
        {isAuthenticated && username && keycloakEnabled && (
          <span className="rounded bg-indicator/10 px-1.5 py-0.5 font-mono text-foreground">
            @{username}
          </span>
        )}
        {shown ? (
          <>
            <span>{scopeName}</span>
            <span data-testid="node-count" data-count={nodeCount}>{nodeCount} {nodeCount === 1 ? 'node' : 'nodes'}</span>
            <span data-testid="edge-count" data-count={edgeCount}>{edgeCount} {edgeCount === 1 ? 'edge' : 'edges'}</span>
          </>
        ) : projectFilePath !== null ? (
          // The project is open, but the canvas on screen isn't loaded.
          <span>{scopeName}</span>
        ) : (
          <span>No project open</span>
        )}
      </div>
    </div>
  );
}
