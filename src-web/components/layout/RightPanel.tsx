import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, X } from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { selectionKeyOf, useCanvasStore } from '@/store/canvasStore';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useCombined } from '@/store/combinedCanvas';
import { nodeOrigin, edgeOrigin } from '@/core/graph/combined';
import { edgeKeyOf } from '@/types/edgeKey';
import { edgeRefKey } from '@/core/graph/engine';
import { useNavigationStore } from '@/store/navigationStore';
import { useUiStore } from '@/store/uiStore';
import { hasNodeType, type InlineNode, type Node } from '@/types';
import { NodeDetailPanel } from '@/components/panels/NodeDetailPanel';
import { PatchEntryPanel } from '@/components/panels/PatchEntryPanel';
import { EdgeDetailPanel } from '@/components/panels/EdgeDetailPanel';
import { EntityPanel } from '@/components/panels/EntityPanel';
import { ValidationPanel } from '@/components/panels/ValidationPanel';
import { useSession, type SessionView } from '@/session';
import { isFormControl } from '@/components/canvas/hooks/useCanvasKeyboard';
import { useFeatures } from '@/workbench/features';
import { OVERLAY_SLIDE_EASING, OVERLAY_SLIDE_MS, overlayPassThroughMs } from '@/lib/overlayTiming';

export function RightPanel() {
  const rightPanelCollapsed = useUiStore((s) => s.rightPanelCollapsed);

  if (rightPanelCollapsed) {
    return (
      <button
        className="flex h-full w-full items-center justify-center border-l border-border bg-background text-muted-foreground hover:text-foreground"
        onClick={() => useUiStore.getState().toggleRightPanel()}
        aria-label="Expand right panel"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
    );
  }

  return <RightPanelContent />;
}

/**
 * The selection the latest walk step made, taken once (session.view.walkSelection). Outside the component: the
 * session's view is a plain object, which the React lint rules read as a hook's value being modified.
 */
function takeWalkSelection(view: SessionView): string | null {
  const selection = view.walkSelection;
  view.walkSelection = null;
  return selection;
}

/**
 * The details panel over the canvas, below OVERLAY_BREAKPOINT_PX. It opens when something is
 * selected, as the panel beside the canvas shows it, except in focus mode, and goes when the
 * selection is cleared, its close button is tapped or Escape is pressed in it. Closed, it leaves the
 * canvas free to pan.
 *
 * A walk step closes it (revealStep), and its selection doesn't open it again: the change list already
 * shows the step's why line and field changes, and the panel would cover the canvas the step is centred
 * in. A tap on the element still opens it (Canvas), and so does any other selection.
 */
export function RightPanelOverlay() {
  const { view } = useSession();
  const open = useUiStore((s) => s.rightOverlayOpen);
  const selection = useCanvasStore(selectionKeyOf);
  const shownFor = useRef<string | null>(null);

  useLayoutEffect(() => {
    const ui = useUiStore.getState();
    // Taken at every selection this panel sees: a walk's selection it did not see (the panel was not shown, or the
    // walk selected what was selected already) is no walk's by the next change.
    const walked = takeWalkSelection(view);
    if (shownFor.current === null) {
      // The window just became narrower than the breakpoint, or a project opened in a narrow one:
      // open if asked to already, or if the panel beside the canvas would be open and showing something.
      const showing = selection !== '' || ui.rightPanelMode !== 'details';
      ui.setRightOverlayOpen(ui.rightOverlayOpen || (!ui.rightPanelCollapsed && showing));
    } else if (selection !== shownFor.current) {
      if (selection !== '') {
        if (!ui.focusMode && selection !== walked) ui.setRightOverlayOpen(true);
      } else if (ui.rightPanelMode === 'details') ui.setRightOverlayOpen(false);
    }
    shownFor.current = selection;
  }, [selection, view]);

  return open ? <DetailsOverlay /> : null;
}

/** Closes the panel over the canvas. Focus goes to the canvas, not to the page with the panel's controls. */
function closeOverlay(view: SessionView) {
  view.canvasElement?.focus({ preventScroll: true });
  useUiStore.getState().setRightOverlayOpen(false);
}

/**
 * The open panel. Each time it opens it slides in from the canvas's right edge, and passes pointer
 * input through to the canvas until it has settled, so the second half of a double-tap or
 * double-click still reaches the node it covers (overlayTiming.ts). Reduced motion drops the slide only.
 */
function DetailsOverlay() {
  const { view } = useSession();
  const [settling, setSettling] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setSettling(false), overlayPassThroughMs());
    return () => clearTimeout(timer);
  }, []);

  return (
    <aside
      data-testid="details-overlay"
      aria-label="Details"
      className="details-overlay"
      data-settling={settling || undefined}
      style={{ animationDuration: `${OVERLAY_SLIDE_MS}ms`, animationTimingFunction: OVERLAY_SLIDE_EASING }}
      onKeyDown={(e) => {
        // An Escape a menu or a field in the panel took is theirs.
        if (e.key !== 'Escape' || e.defaultPrevented || isFormControl(e.target as Element)) return;
        e.preventDefault();
        closeOverlay(view);
      }}
    >
      <div className="flex shrink-0 justify-end border-b border-border">
        <button
          type="button"
          aria-label="Close details"
          className="flex size-11 items-center justify-center text-muted-foreground pressable-icon hover:bg-accent hover:text-accent-foreground"
          onClick={() => closeOverlay(view)}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <RightPanelContent />
      </div>
    </aside>
  );
}

/** What the details panel shows, beside the canvas or over it. */
function RightPanelContent() {
  const rightPanelMode = useUiStore((s) => s.rightPanelMode);
  const currentCanvasId = useNavigationStore((s) => s.currentCanvasId);
  const selectedNodeIds = useCanvasStore((s) => s.selectedNodeIds);
  const selectedEdgeKeys = useCanvasStore((s) => s.selectedEdgeKeys);
  const canvas = useFileStore((s) => s.getCanvas(currentCanvasId));
  // The registry, not the store's stable `resolve`: a reload of the project's types replaces it,
  // and the panel must then show the selected node's type as it now is.
  const registry = useRegistryStore((s) => s.registry);
  const combined = useCombined(currentCanvasId);
  const features = useFeatures();

  if (rightPanelMode === 'entities') {
    return <EntityPanel />;
  }

  // Without the registry feature nothing opens this mode; if it is set anyway the details view shows.
  if (rightPanelMode === 'registry' && features.registry) {
    return <features.registry.Panel />;
  }

  if (rightPanelMode === 'validation') {
    return <ValidationPanel />;
  }

  // An extending project shows the combined canvas, so the panels edit what is drawn.
  const shown = combined?.canvas ?? canvas?.data;
  // A panel remounts when the view switches between the combined canvas and the project's own file.
  const mode = combined ? 'c' : 'o';
  const allNodes = shown?.nodes ?? [];

  const selectedNodes = [...selectedNodeIds].flatMap((id) => allNodes.filter((n) => n.id === id).slice(0, 1));
  // Only typed inline nodes get the type-driven form; RefNodes are not editable here.
  const selectedInlineNodes = selectedNodes.filter((n): n is InlineNode => hasNodeType(n));
  // In an extending project, an entry with neither `ref` nor `type` enriches a base node.
  // Only while the base isn't ready: with a combined canvas every typed node has the full panels.
  const selectedPatchEntries: Node[] = selectedNodes.filter((n: Node) => !('ref' in n) && !hasNodeType(n));

  const totalSelected = selectedNodeIds.size + selectedEdgeKeys.size;

  let content: ReactNode;
  let contentKey: string;

  if (totalSelected === 0) {
    contentKey = 'empty';
    content = (
      <div className="p-4">
        <h3 className="text-sm font-medium text-muted-foreground">Detail Panel</h3>
        <p className="mt-2 text-xs text-muted-foreground">Select a node to view its properties.</p>
      </div>
    );
  } else if (selectedEdgeKeys.size === 1 && selectedNodeIds.size === 0) {
    // Single edge selected — resolve edge from canvas data
    const edgeKey = [...selectedEdgeKeys][0];
    const allEdges = shown?.edges ?? [];
    const edge = allEdges.find((e) => edgeRefKey(e) === edgeKey);
    if (edge) {
      contentKey = `edge-${edgeKey}`;
      content = <EdgeDetailPanel
          key={`${mode}:${edgeKey}`}
          edge={edge}
          canvasId={currentCanvasId}
          origin={combined ? edgeOrigin(combined, edgeKeyOf(edge.from, edge.to)) : undefined}
        />;
    } else {
      contentKey = 'edge-not-found';
      content = (
        <div className="p-4">
          <p className="text-xs text-muted-foreground">Edge not found.</p>
        </div>
      );
    }
  } else if (selectedEdgeKeys.size > 1 && selectedNodeIds.size === 0) {
    const count = selectedEdgeKeys.size;
    contentKey = `multi-edges-${count}`;
    content = (
      <div className="p-4">
        <h3 className="text-sm font-medium text-muted-foreground">{count} Edges Selected</h3>
        <p className="mt-2 text-xs text-muted-foreground">
          Select a single edge to view its properties.
        </p>
      </div>
    );
  } else if (totalSelected > 1) {
    contentKey = `multi-${totalSelected}`;
    content = (
      <div className="p-4">
        <h3 className="text-sm font-medium text-muted-foreground">
          {totalSelected} items selected
        </h3>
        <p className="mt-2 text-xs text-muted-foreground">
          Select a single node to view its properties.
        </p>
      </div>
    );
  } else if (selectedInlineNodes.length === 1) {
    const node = selectedInlineNodes[0];
    const nodeDef = registry?.resolve(node.type);
    contentKey = `node-${node.id}`;
    content = (
      <NodeDetailPanel
        key={`${mode}:${node.id}`}
        node={node}
        nodeDef={nodeDef}
        canvasId={currentCanvasId}
        origin={combined ? nodeOrigin(combined, node.id) : undefined}
      />
    );
  } else if (selectedPatchEntries.length === 1) {
    const node = selectedPatchEntries[0];
    contentKey = `patch-${node.id}`;
    content = <PatchEntryPanel key={node.id} node={node} />;
  } else {
    // Single RefNode selected — no inline editing
    contentKey = 'refnode';
    content = (
      <div className="p-4">
        <h3 className="text-sm font-medium text-muted-foreground">Reference Node</h3>
        <p className="mt-2 text-xs text-muted-foreground">
          This node references another canvas. Double-click to dive in.
        </p>
      </div>
    );
  }

  return (
    <ScrollArea className="h-full overflow-hidden">
      {/* Keyed so a new selection always mounts fresh panel state. No transition: selection is constant. */}
      <div key={contentKey}>{content}</div>
    </ScrollArea>
  );
}
