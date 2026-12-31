import { useState, useCallback, useEffect, useEffectEvent, useRef } from 'react';
import { ReactFlow, Background, BackgroundVariant, Controls, useReactFlow, useStoreApi, useUpdateNodeInternals, applyNodeChanges, getViewportForBounds } from "@xyflow/react";
import type { Node as RFNode, Edge as RFEdge, FitViewOptions, NodeChange, OnSelectionChangeParams, Viewport } from "@xyflow/react";
import { useCanvasRenderer } from "./hooks/useCanvasRenderer";
import { useCanvasKeyboard } from "./hooks/useCanvasKeyboard";
import { useCanvasInteractions } from "./hooks/useCanvasInteractions";
import { useCanvasNavigation } from "./hooks/useCanvasNavigation";
import { useLateTypesRefit } from "./hooks/useLateTypesRefit";
import { NodeRenderer } from "../nodes/NodeRenderer";
import { GhostNodeRenderer } from "../nodes/GhostNodeRenderer";
import { ZoneFrameRenderer } from "../nodes/ZoneFrameRenderer";
import { EdgeRenderer } from "../edges/EdgeRenderer";
import { Breadcrumb } from "../shared/Breadcrumb";
import { ContextMenu } from "../shared/ContextMenu";
import type { ContextMenuState } from "../shared/ContextMenu";
import { CommandPalette } from "../shared/CommandPalette";
import { DiffFilterBar } from "./DiffFilterBar";
import { ChangeList } from './ChangeList';
import { UnavailableCanvas } from "./UnavailableCanvas";
import { CanvasKey } from "./CanvasKey";
import { CreateSubsystemDialog } from "@/components/CreateSubsystemDialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import type { CanvasNodeData, CanvasEdgeData } from "./types";
import { useCanvasStore, zoomToTier } from "@/store/canvasStore";
import { useNavigationStore } from "@/store/navigationStore";
import { useUiStore } from "@/store/uiStore";
import { useToolStore } from "@/store/toolStore";
import { useFileStore } from "@/store/fileStore";
import { useProjectWritable } from "@/store/editGate";
import { resolveAutoFitAction, baseIsPending, mountedWithContent, shouldRefitForCombined, mountedWithNodesAfter, type AutoFitAction } from "./autoFitAction";
import { useBaseStore } from "@/store/baseStore";
import { getCombined, viewOf } from "@/store/combinedCanvas";
import { computeLayout } from "@/core/layout/elk";
import { buildLayoutInput, layoutAddedEntries, layoutAddedNodes, layoutGroupsOf } from "./layoutInput";
import { isBaseOwnedEntry, isPatchCanvas } from "@/storage/patchCanvases";
import { applyLayout } from "./applyLayout";
import { useSessionView } from './hooks/useSessionView';
import { useSession, registerCanvasCommands, type SessionView } from '@/session';
import { deepActiveElement, elementAt, elementsAt, eventOrigin, isFocusLost } from '@/guest/dom';
import { useGuestActive } from '@/guest';
import { GHOST_NODE_PREFIX } from "./hooks/useCanvasRenderer";
import { edgeLabelOf } from '@/core/overlay/address';
import { edgeRefKey } from '@/core/graph/engine';
import { viewportDuration } from '@/lib/motion';
import { zoomAroundPoint } from './zoomAroundPoint';
import { paneDoubleTap } from './paneDoubleTap';
import { attachTouchGestures } from '@/lib/touchGestures';
import { noteCanvasPointer } from '@/lib/overlayTiming';
import { FRAME_NODE_TYPE, handlesToRemeasure, isMeasuredNode, keepReactFlowState, selectionChanges, withSelection } from './mapCanvasData';
import { MULTI_SELECT_KEYS, isMultiSelectClick } from './multiSelect';
import { badgeKindAt } from '../nodes/badges';
import { hasNodeType } from '@/types/schema';
import { getFrameModel } from '@/store/frameModel';
import { commitDrop, describeChanges, dropOutcome, movedBy, noteWrite } from '@/store/frameWrites';
import { mergeAsk, mergeTarget, stackAt, stackDropOf, type StackDrop } from '@/store/mergeDrop';
import { jobDropAsk } from '@/store/jobDrop';
import type { JobAsk } from '@/store/jobDialogStore';
import type { JobDrag } from '@/store/canvasStore';
import { jobDropTargetOf, useJobDrag } from './hooks/useJobDrag';
import { JobDragGhost } from './JobDragGhost';
import { frameMemberIds } from '@/core/frames/model';
import type { MembershipChange, Point, Size } from '@/core/frames/types';
import { ZoneMoveDialog } from './ZoneMoveDialog';
import { JobDialog } from './JobDialog';

const nodeTypes = { archNode: NodeRenderer, archGhostNode: GhostNodeRenderer, [FRAME_NODE_TYPE]: ZoneFrameRenderer };
const edgeTypes = { archEdge: EdgeRenderer };

/**
 * A drag that holds a frame. ReactFlow moves only the nodes it drags; the frame's members (nested
 * frames included) follow the node under the pointer from where the store has them.
 */
interface Follow {
  anchorId: string;
  anchorStart: Point;
  origins: Map<string, Point>;
}

/**
 * A canvas's arrival fit, waiting for the canvas it was set for (`canvasId`) to be measured: the whole canvas, the
 * view saved when it was left, or the target a walk step or a reveal left on `session.view` when the canvas has
 * nothing else to frame.
 */
type PendingFit = { canvasId: string } & ({ type: 'fitView' } | { type: 'restoreViewport'; viewport: Viewport } | { type: 'focus' });

// Outside the component: the session's view is a plain object, which the React lint rules read as a hook's
// value being modified.
function clearViewFocus(view: SessionView): void {
  view.focus = null;
}

function setFramedCanvas(view: SessionView, canvasId: string | null, awaitingBase = false): void {
  view.framedCanvasId = canvasId;
  view.awaitingBase = canvasId !== null && awaitingBase;
}

const idsWhere = (nodes: RFNode<CanvasNodeData>[], test: (n: RFNode<CanvasNodeData>) => boolean): ReadonlySet<string> =>
  new Set(nodes.filter(test).map((n) => n.id));
const isFrameNode = (n: RFNode<CanvasNodeData>) => n.type === FRAME_NODE_TYPE;

/** What a point on the canvas is over: a node, an edge, the empty pane, or neither (a control, an overlay). */
type CanvasItem = { kind: 'node' | 'edge'; id: string } | { kind: 'pane' };

function canvasItemAt(root: HTMLElement, at: Element | null): CanvasItem | null {
  const flow = root.querySelector('.react-flow');
  if (!at || !flow || at.closest('.react-flow') !== flow) return null;
  const item = at.closest('.react-flow__node, .react-flow__edge');
  const id = item?.getAttribute('data-id');
  if (item && id) return { kind: item.classList.contains('react-flow__node') ? 'node' : 'edge', id };
  return at.classList.contains('react-flow__pane') ? { kind: 'pane' } : null;
}

/** `nodes` with each id in `held` at its held spot; the array itself when every one is already there. */
function placeAt(nodes: RFNode<CanvasNodeData>[], held: ReadonlyMap<string, Point>): RFNode<CanvasNodeData>[] {
  let moved = false;
  const out = nodes.map((n) => {
    const p = held.get(n.id);
    if (!p || (n.position.x === p.x && n.position.y === p.y)) return n;
    moved = true;
    return { ...n, position: { x: p.x, y: p.y } };
  });
  return moved ? out : nodes;
}

export function Canvas() {
  const session = useSession();
  const { nodes: storeNodes, edges, placementPending, autoPlacedCount } = useCanvasRenderer();
  const { diveIn, goUp } = useCanvasNavigation();
  const toolMode = useToolStore((s) => s.mode);
  const writable = useProjectWritable();
  const active = useGuestActive();

  // ---------------------------------------------------------------------------
  // Local node state for smooth dragging.
  // ReactFlow controlled mode requires ALL changes (including drag positions)
  // to be applied via applyNodeChanges. We sync from the engine store whenever
  // it changes, and apply drag changes locally for smooth visual feedback.
  // ---------------------------------------------------------------------------
  const [rfNodes, setRfNodes] = useState<RFNode<CanvasNodeData>[]>(storeNodes);
  // The store nodes the last sync saw, and which of them are frames (hidden ones included) and
  // which are the canvas's own measured nodes. Read by onNodesChange.
  const prevStoreNodesRef = useRef(storeNodes);
  const frameIdsRef = useRef(idsWhere(storeNodes, isFrameNode));
  const measuredIdsRef = useRef(idsWhere(storeNodes, isMeasuredNode));
  // Where dropped nodes stay while the zone or job dialog asks about them; nothing is written until it is answered.
  const heldRef = useRef<ReadonlyMap<string, Point> | null>(null);
  const followRef = useRef<Follow | null>(null);
  // Where the box being dragged alone could be merged into another node; set as its drag starts.
  const stackDropRef = useRef<StackDrop | undefined>(undefined);
  // The canvas the last sync's nodes are on: a node of the same id on another canvas is another node.
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const syncedCanvasRef = useRef(canvasId);
  // Nodes whose handles ReactFlow is to measure again once it has been given them.
  const remeasureRef = useRef<string[]>([]);
  const updateNodeInternals = useUpdateNodeInternals();

  useEffect(() => {
    const sameCanvas = syncedCanvasRef.current === canvasId;
    syncedCanvasRef.current = canvasId;
    const prev = sameCanvas ? prevStoreNodesRef.current : [];
    prevStoreNodesRef.current = storeNodes;
    frameIdsRef.current = idsWhere(storeNodes, isFrameNode);
    measuredIdsRef.current = idsWhere(storeNodes, isMeasuredNode);
    // Every edit and registry replace maps every node again. ReactFlow keeps each node's measured
    // size across it (keepReactFlowState), so no node is hidden to be measured again. Every node
    // then has the store's selection (withSelection), one ReactFlow is given for the first time
    // too: a paste selects its copies before they are drawn.
    // The selection is read, not subscribed to: selecting must never map the nodes again.
    const selectedIds = session.canvas.getState().selectedNodeIds;
    remeasureRef.current.push(...handlesToRemeasure(prev, storeNodes));
    const held = heldRef.current;
    setRfNodes((local) => {
      const kept = withSelection(keepReactFlowState(prev, storeNodes, local, selectedIds), selectedIds);
      return held ? placeAt(kept, held) : kept;
    });
  }, [storeNodes, canvasId, session]);

  // A node that keeps its measured size also keeps its old handle positions, so one whose ports may
  // have changed is measured again. Runs once ReactFlow has the nodes; the measuring waits a frame.
  useEffect(() => {
    const ids = remeasureRef.current;
    if (ids.length === 0) return;
    remeasureRef.current = [];
    updateNodeInternals(ids);
  }, [rfNodes, updateNodeInternals]);

  // Every node back where the store has it. A dragged node's local copy keeps its dropped spot even
  // though its store object never changed, so positions come from the store, not the keep rule.
  // ReactFlow's copies are kept otherwise: they carry `measured` and the selection. `released`: the
  // hold this drop set, cleared only if no later drop has replaced it.
  const restore = useCallback((released?: ReadonlyMap<string, Point>) => {
    if (heldRef.current === released) heldRef.current = null;
    const held = heldRef.current;
    setRfNodes((local) => {
      const byId = new Map(local.map((n) => [n.id, n]));
      const back = prevStoreNodesRef.current.map((stored) => {
        const mine = byId.get(stored.id);
        if (!mine) return stored;
        const { x, y } = stored.position;
        return mine.position.x === x && mine.position.y === y ? mine : { ...mine, position: stored.position };
      });
      return held ? placeAt(back, held) : back;
    });
  }, []);

  /**
   * Makes the job edit a gesture asks for, once the job dialog is answered with a name. A refusal
   * shows in the "Not saved" pill, at once when no name could make the edit. A box dropped to make
   * it (`held`) stays where it was dropped until then; anything short of the confirm button, or a
   * refusal, puts it back.
   */
  const finishJobEdit = useCallback(
    async (canvasId: string, ask: JobAsk, held?: ReadonlyMap<string, Point>) => {
      const putBack = () => {
        if (held) restore(held);
      };
      if ('refused' in ask) {
        noteWrite(session, ask.refused, false);
        return putBack();
      }
      if (held) heldRef.current = held;
      const answer = await session.jobDialog.getState().ask(ask.request);
      if (answer.choice !== 'confirm') return putBack();
      if (held) heldRef.current = null;
      const edit = ask.edit(answer.name);
      const result = session.graph.getState().editJobs(canvasId, edit);
      noteWrite(session, result, result.ok);
      if (!result.ok) return putBack();
      // The merged box is gone, so it can't stay selected.
      if (edit.kind === 'merge') session.canvas.getState().deselectNodes([edit.boxId]);
    },
    [restore, session],
  );

  /**
   * Writes a finished drag. A single box dropped on a node that can take it as a job asks to merge
   * it, whatever zone it lands in. A drop that changes zone membership asks first; until it's
   * answered the nodes stay at `held` (by default where they were dropped) and nothing is written.
   * Anything short of "Move", or a write that changes nothing, puts them back.
   */
  const finishDrop = useCallback(
    async (canvasId: string, dragged: ReadonlyMap<string, Point>, held: ReadonlyMap<string, Point> = dragged) => {
      const commit = (positions: ReadonlyMap<string, Point>, changes?: readonly MembershipChange[]) => {
        if (!commitDrop(session, canvasId, positions, changes)) restore();
      };
      const model = getFrameModel(session, canvasId);
      // A read-only canvas refuses the write anyway, and the refusal puts the nodes back; asking
      // first would only promise a move that can't be made.
      if (!model || !session.canEdit(canvasId).ok) return commit(dragged);
      const merge = mergeTarget(session, canvasId, model, dragged);
      if (merge) return finishJobEdit(canvasId, mergeAsk(session, canvasId, merge), held);
      const outcome = dropOutcome(session, canvasId, model, dragged);
      if (outcome.refused) return restore();
      if (outcome.changes.length === 0) return commit(outcome.positions);

      heldRef.current = held;
      const answer = await session.zoneDialog.getState().ask({
        kind: 'move',
        title: 'Change zone membership?',
        rows: describeChanges(session, canvasId, model, outcome.changes),
        confirmLabel: 'Move',
        declineLabel: 'Cancel',
      });
      if (answer !== 'confirm') return restore(held);
      heldRef.current = null;
      commit(outcome.positions, outcome.changes);
    },
    [finishJobEdit, restore, session],
  );

  // -------------------------------------------------------------------------
  // ReactFlow instance — needed by onNodesChange, auto-fit, auto-layout, etc.
  // -------------------------------------------------------------------------
  const reactFlow = useReactFlow();
  const rfStore = useStoreApi();
  // Declared before the auto-fit code below, which marks the canvas while a fit is pending.
  const canvasRootRef = useRef<HTMLDivElement>(null);

  // ---------------------------------------------------------------------------
  // Auto-fit refs — declared before onNodesChange which references pendingFitRef.
  // See the auto-fit effect further down for the logic that populates these.
  // ---------------------------------------------------------------------------
  // Counts the canvas data, not the drawn nodes: positionless nodes are hidden
  // until placed, and that is not "mounted empty".
  // An extending project's base loads after mount; its combined canvas is content too (see baseIsPending).
  // Evaluated every render; only the first render's values seed the refs below.
  const nodeCountNow = viewOf(session, session.navigation.getState().currentCanvasId)?.nodes?.length ?? 0;
  const mountedWithContentNow = mountedWithContent(
    nodeCountNow,
    !!session.file.getState().project?.extends,
    session.base.getState().status,
  );
  const mountedWithNodesRef = useRef(mountedWithContentNow);
  // The combined canvas does not exist until the base has loaded; fitting now would frame the patch data.
  const extending = useFileStore((st) => !!st.project?.extends);
  const baseWaiting = useBaseStore((st) => baseIsPending(extending, st.status));
  // True while "mounted with nodes" holds only because the base was pending.
  const countedOnlyForBaseRef = useRef(mountedWithContentNow && nodeCountNow === 0);
  const baseStatus = useBaseStore((st) => st.status);
  const prevBaseStatusRef = useRef(baseStatus);
  const hasFittedRef = useRef(false);
  // While an arrival fit waits for its nodes to be measured, the view holds still where it was, and
  // the canvas carries `data-fit-pending`: holding still is not the final view yet. Tests that read
  // the view wait for it to go (waitForViewportToSettle).
  const pendingFitRef = useRef<PendingFit | null>(null);
  // What `data-fit-pending` says, kept where the code can read it: from when an arrival fit is set until it has run
  // with none other waiting. Still true in the frame between a fit taken from `pendingFitRef` and its run.
  const fitMarkedRef = useRef(false);
  // The canvas the arrival code last ran for (the canvasId effect below): the canvas React Flow shows. Null once the
  // canvas has gone, so a frame still to run for it publishes and frames nothing.
  const arrivedCanvasRef = useRef<string | null>(null);
  // Whether the fit effect has decided what the canvas shown gets since it arrived or its fit was re-armed: until
  // then it waits for nodes to be placed or for a base, and a fit is still to come.
  const fitDecidedRef = useRef(false);
  // The fit effect's last run found the canvas shown waiting only for an extending project's base, which may never
  // come: until the base settles, the canvas counts as framed as the view stands (session.view.awaitingBase).
  const awaitingBaseRef = useRef(false);
  /**
   * Publishes the canvas shown as framed (session.view.framedCanvasId) once its arrival fit has been decided, or waits
   * only for the base, and no fit is marked as waiting; as not framed otherwise. A reveal on a canvas not framed
   * leaves its target for the fit to come; one made at once would be framed over by it.
   *
   * A target still waiting for the canvas as it becomes framed has been taken by no fit, and no fit is to come for it
   * but the one after a base (one left for a canvas whose fit then waited for its base). It is framed a frame later,
   * once the canvas's view and commands are registered, and kept while the base is still to come.
   */
  const publishFramed = useCallback(() => {
    const ready = (fitDecidedRef.current || awaitingBaseRef.current) && !fitMarkedRef.current;
    const framed = ready ? arrivedCanvasRef.current : null;
    const before = session.view.framedCanvasId;
    setFramedCanvas(session.view, framed, awaitingBaseRef.current);
    const left = session.view.focus;
    if (framed === null || framed === before || left?.canvasId !== framed) return;
    requestAnimationFrame(() => {
      if (session.view.focus !== left || session.view.framedCanvasId !== framed) return;
      if (!session.view.awaitingBase) clearViewFocus(session.view);
      left.fit();
    });
  }, [session]);
  // The project's own types arrived after this canvas was framed: the fit effect frames it again
  // once the nodes have been measured with them, and until then the canvas is not framed. The types
  // come with a new registry, which maps every node again, so the fit effect always runs after this.
  const rearmFit = useCallback(() => {
    hasFittedRef.current = false;
    fitDecidedRef.current = false;
    publishFramed();
  }, [publishFramed]);
  const { onMoveStart: noteMoveStart, touched: viewportTouched } = useLateTypesRefit(rearmFit);

  /**
   * Runs an arrival fit. A target a walk step or a reveal left waiting on `session.view` for this fit's canvas is
   * framed instead, once. One waiting for another canvas means this canvas has been left for that one, whose own
   * arrival will frame it: this fit would frame the wrong canvas, so it does nothing. With no target waiting, it fits
   * or restores as asked.
   */
  const runArrivalFit = useCallback((pending: PendingFit) => {
    const focus = session.view.focus;
    if (focus) {
      if (focus.canvasId !== pending.canvasId) return;
      clearViewFocus(session.view);
      focus.fit();
    } else if (pending.type === 'restoreViewport') {
      reactFlow.setViewport(pending.viewport, { duration: viewportDuration(300) });
    } else if (pending.type === 'fitView') {
      reactFlow.fitView({ duration: viewportDuration(300), padding: 0.1 });
    }
  }, [reactFlow, session]);

  /**
   * Runs an arrival fit that was due a frame ago, and drops the pending mark once no other fit waits. A fit set for a
   * canvas no longer shown (left in that frame, or the box gone) frames nothing.
   */
  const finishArrivalFit = useCallback((pending: PendingFit) => {
    if (pending.canvasId === arrivedCanvasRef.current) runArrivalFit(pending);
    if (pendingFitRef.current) return;
    fitMarkedRef.current = false;
    canvasRootRef.current?.removeAttribute('data-fit-pending');
    publishFramed();
  }, [runArrivalFit, publishFramed]);

  const onNodesChange = useCallback((changes: NodeChange<RFNode<CanvasNodeData>>[]) => {
    // Worked out here, not in the updater: the drag end below clears the ref before React runs it.
    const follow = followRef.current;
    const anchor = follow ? changes.find((c) => c.type === 'position' && c.id === follow.anchorId) : undefined;
    const to = anchor?.type === 'position' ? anchor.position : undefined;
    const along =
      follow && to ? movedBy(follow.origins, { x: to.x - follow.anchorStart.x, y: to.y - follow.anchorStart.y }) : undefined;
    // Apply ALL changes locally so ReactFlow can render smooth drag movement
    setRfNodes((nds) => {
      const next = applyNodeChanges(changes, nds);
      return along ? placeAt(next, along) : next;
    });

    // Frames are drawn round these sizes. A frame's own size, or a ghost's, never feeds back.
    const canvasId = session.navigation.getState().currentCanvasId;
    const measured: [string, Size][] = [];
    let frameMeasured = false;
    for (const c of changes) {
      if (c.type !== 'dimensions') continue;
      if (frameIdsRef.current.has(c.id)) frameMeasured = true;
      else if (c.dimensions && measuredIdsRef.current.has(c.id)) measured.push([c.id, c.dimensions]);
    }
    if (measured.length > 0) session.nodeSize.getState().record(canvasId, measured);

    // When ReactFlow reports dimension changes, nodes have been measured in the
    // DOM with real width/height. If an arrival fit is pending, execute it
    // now — this is the earliest safe moment. On a canvas with frames
    // that is once a frame has been measured: frames are laid out only after
    // their members' sizes, and the fit counts measured nodes only.
    const measuredForFit =
      frameIdsRef.current.size > 0 ? frameMeasured : changes.some((c) => c.type === 'dimensions');
    if (pendingFitRef.current && measuredForFit) {
      const pending = pendingFitRef.current;
      pendingFitRef.current = null;
      // One frame later: in a frame where the canvas itself also resized (a banner above it
      // left), ReactFlow learns the nodes' sizes before the canvas's, and the fit must use
      // the canvas's final size.
      requestAnimationFrame(() => finishArrivalFit(pending));
    }

    // A drag is written only when it ends; a multi-node drag ends with one change per node, written
    // together. Ghost nodes are render-only and never saved.
    const drops = new Map<string, Point>();
    for (const change of changes) {
      if (change.type === 'position' && change.position && !change.dragging && !change.id.startsWith(GHOST_NODE_PREFIX)) {
        drops.set(change.id, change.position);
      }
    }
    if (drops.size > 0) {
      followRef.current = null;
      // Frame members are held and written where they followed to, not only the dragged nodes.
      void finishDrop(canvasId, drops, along ? new Map([...along, ...drops]) : drops);
    }
  }, [finishArrivalFit, finishDrop, session]);

  // ---------------------------------------------------------------------------
  // Selection sync: ReactFlow → Zustand.
  // When the user drag-selects nodes on the canvas, ReactFlow fires
  // onSelectionChange with the currently selected nodes. We sync these IDs
  // back to the Zustand store, filtering out ghost nodes which are render-only.
  // ---------------------------------------------------------------------------
  const onSelectionChange = useCallback(({ nodes }: OnSelectionChangeParams) => {
    const ids = nodes
      .map((n) => n.id)
      .filter((id) => !id.startsWith(GHOST_NODE_PREFIX));

    if (ids.length > 0) {
      session.canvas.getState().selectNodes(ids);
    }
  }, [session]);

  // A box resets ReactFlow's selection when it starts to be drawn (resetSelectedElements in Pane's
  // pointer-move, before this fires), whatever key is held, and it reports that empty selection,
  // which onSelectionChange ignores. Clearing the store here keeps the two the same when the box
  // then holds nothing; a box that holds nodes selects them as it grows.
  const onSelectionStart = useCallback(() => {
    session.canvas.getState().clearSelection();
  }, [session]);

  // ---------------------------------------------------------------------------
  // Selection sync: Zustand → ReactFlow.
  // Escape, Select All, the palette, the context menu, reveal and navigation select through the
  // store alone, while ReactFlow's own selection is what a drag and the arrow keys move. Each
  // store change reaches ReactFlow as its own select changes, on the nodes whose flag differs
  // (withSelection), so no other node becomes a new object. Subscribed outside React so that
  // selecting never maps the nodes again (that once hid nodes on WebKit, ReactFlow #015); setRfNodes
  // does render the canvas when a flag differs.
  // The echo, ReactFlow reporting the same selection back, changes nothing. It also cannot arrive
  // after a newer store selection: ReactFlow's reports come from sync-lane commits, and React 19 runs
  // a sync-lane commit's effects inside that commit. A React or ReactFlow upgrade that defers those
  // effects would reopen that race.
  // ---------------------------------------------------------------------------
  useEffect(
    () =>
      session.canvas.subscribe((state, prev) => {
        const selected = state.selectedNodeIds;
        if (selected === prev.selectedNodeIds) return;
        // ReactFlow draws a box round a selection it made by dragging one, and gives it focus so the
        // arrow keys move what it holds. A selection the store made has no box.
        const rf = rfStore.getState();
        if (rf.nodesSelectionActive && selectionChanges(rf.nodeLookup.values(), selected).length > 0) {
          rfStore.setState({ nodesSelectionActive: false });
        }
        setRfNodes((nds) => withSelection(nds, selected));
      }),
    [rfStore, session],
  );

  // -------------------------------------------------------------------------
  // Delete confirmation state
  // -------------------------------------------------------------------------
  const [pendingDelete, setPendingDelete] = useState<{ label: string; action: () => void } | null>(null);

  // -------------------------------------------------------------------------
  // Command palette state
  // -------------------------------------------------------------------------
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteInitial, setPaletteInitial] = useState('');
  const [paletteMode, setPaletteMode] = useState<'default' | 'subsystem'>('default');
  const [subsystemType, setSubsystemType] = useState<string | null>(null);
  const openPalette = useCallback((prefix = '') => {
    setPaletteInitial(prefix);
    setPaletteOpen(true);
  }, []);
  const closePalette = useCallback(() => {
    setPaletteOpen(false);
    setPaletteMode('default');
  }, []);

  // ---------------------------------------------------------------------------
  // Auto-fit effect: defers fitView/setViewport until onNodesChange reports
  // 'dimensions' events (see refs + onNodesChange above). A safety timeout
  // handles cases where dimensions are already cached.
  // ---------------------------------------------------------------------------
  // Declared before the fit effect: both react to the same status change, and this one runs first.
  useEffect(() => {
    const prev = prevBaseStatusRef.current;
    prevBaseStatusRef.current = baseStatus;
    const nav = session.navigation.getState();
    const saved = nav.getSavedViewport(nav.currentCanvasId);
    if (shouldRefitForCombined(prev, baseStatus, saved)) {
      // The combined canvas has arrived over the fallback view the first fit framed. One the base
      // left empty counts as mounted empty: its first node added must not fit. The canvas stopped
      // counting as framed when the store took the base (the subscription below).
      hasFittedRef.current = false;
      mountedWithNodesRef.current = (viewOf(session, session.navigation.getState().currentCanvasId)?.nodes?.length ?? 0) > 0;
      countedOnlyForBaseRef.current = false;
      return;
    }
    mountedWithNodesRef.current = mountedWithNodesAfter(
      mountedWithNodesRef.current,
      countedOnlyForBaseRef.current,
      baseStatus,
    );
    if (baseStatus !== 'idle' && baseStatus !== 'loading') countedOnlyForBaseRef.current = false;
  }, [baseStatus, session]);

  // The base arriving re-arms the fit (the effect above) from the moment the store takes it, not from the commit
  // that draws the combined canvas: a reveal in between is left for that fit, not framed over by it. The new base
  // brings the combined canvas's nodes, so the fit effect always runs after this.
  useEffect(
    () =>
      session.base.subscribe((state, prev) => {
        const shown = arrivedCanvasRef.current;
        if (shown === null) return;
        const saved = session.navigation.getState().getSavedViewport(shown);
        if (!shouldRefitForCombined(prev.status, state.status, saved)) return;
        fitDecidedRef.current = false;
        awaitingBaseRef.current = false;
        publishFramed();
      }),
    [publishFramed, session],
  );

  // Entering or leaving a subsystem is a new canvas to frame. The navigation's own fit runs before the
  // frames exist, so this one, which waits for them to be measured, sets the final view.
  // The empty-canvas guard is recomputed for the canvas entered too: an empty one must not fit
  // (and so restore an old view) when its first node is added later. So is whether it counts as
  // content only because the base is pending, which decides the guard once the base settles.
  // A target waiting on the view for another canvas is dropped here, on every arrival, before the fit
  // effect waits for this canvas's nodes to be placed: that canvas was left before it arrived, and a
  // return to it must get its own fit or saved view.
  // A fit set for the canvas left, still waiting, is dropped with its mark: it would frame nothing of this
  // one, and its mark would keep this canvas from counting as framed while this one's arrival takes the skip.
  // The canvas entered is not framed until the fit effect has decided its arrival and that fit has run;
  // with no canvas mounted, none is.
  useEffect(() => {
    hasFittedRef.current = false;
    arrivedCanvasRef.current = canvasId;
    fitDecidedRef.current = false;
    awaitingBaseRef.current = false;
    if (pendingFitRef.current && pendingFitRef.current.canvasId !== canvasId) {
      pendingFitRef.current = null;
      fitMarkedRef.current = false;
      canvasRootRef.current?.removeAttribute('data-fit-pending');
    }
    publishFramed();
    if (session.view.focus && session.view.focus.canvasId !== canvasId) clearViewFocus(session.view);
    const count = viewOf(session, canvasId)?.nodes?.length ?? 0;
    mountedWithNodesRef.current = mountedWithContent(
      count,
      !!session.file.getState().project?.extends,
      session.base.getState().status,
    );
    countedOnlyForBaseRef.current = mountedWithNodesRef.current && count === 0;
    return () => {
      arrivedCanvasRef.current = null;
      setFramedCanvas(session.view, null);
    };
  }, [canvasId, publishFramed, session]);

  useEffect(() => {
    const canvasId = session.navigation.getState().currentCanvasId;
    const saved = session.navigation.getState().getSavedViewport(canvasId);
    // Wait until positionless nodes are placed, or the fit would frame a partial picture. While only the
    // base is pending, which may never come, the canvas counts as framed as the view stands (as before
    // the base, no fit is made): a reveal there is framed now, and again by the fit that follows the base.
    // A fit still waiting when the base goes back to loading (a new load) is dropped with its mark, or the
    // canvas would not count as framed until a base that may never come: the fit after the base is decided
    // afresh, as the base arriving re-arms it.
    if (placementPending || baseWaiting) {
      awaitingBaseRef.current = baseWaiting && !placementPending;
      if (awaitingBaseRef.current && pendingFitRef.current) {
        pendingFitRef.current = null;
        fitMarkedRef.current = false;
        canvasRootRef.current?.removeAttribute('data-fit-pending');
        hasFittedRef.current = false;
      }
      publishFramed();
      return;
    }
    awaitingBaseRef.current = false;
    // Ghosts (inherited-edge ends, removed base nodes) are not content to frame.
    const realCount = storeNodes.filter(
      (n) => !n.id.startsWith(GHOST_NODE_PREFIX) && n.data.diffStatus !== 'removed',
    ).length;
    let action: AutoFitAction | { type: 'focus' } = resolveAutoFitAction(
      hasFittedRef.current,
      realCount,
      mountedWithNodesRef.current,
      saved,
      autoPlacedCount > 0 && autoPlacedCount === realCount,
    );
    // A target waiting for this canvas is framed on arrival even when there is nothing else to frame (only ghosts).
    if (!hasFittedRef.current && action.type === 'skip' && session.view.focus?.canvasId === canvasId) {
      action = { type: 'focus' };
    }

    if (action.type !== 'skip') {
      hasFittedRef.current = true;
      // Store the pending action — it will be executed when onNodesChange
      // reports 'dimensions' events (confirming real DOM measurements).
      pendingFitRef.current = { ...action, canvasId };
      fitMarkedRef.current = true;
      canvasRootRef.current?.setAttribute('data-fit-pending', '');
    }
    // The arrival is decided: a fit now waits, and the canvas is framed once it has run, or there is nothing
    // to frame (a skip), and the canvas is framed as it is.
    fitDecidedRef.current = true;
    publishFramed();
    // A fit still waiting re-arms the timer: frames are laid out in a later store
    // update than the one that set the fit, which cleared the first timer.
    if (!pendingFitRef.current) return;

    // Safety timeout: if dimensions are already cached and ReactFlow does
    // not emit new dimension changes, execute the pending action anyway.
    const safetyTimer = setTimeout(() => {
      const pending = pendingFitRef.current;
      if (!pending) return;
      pendingFitRef.current = null;
      // One frame later, as in onNodesChange: the canvas's own size must be current.
      requestAnimationFrame(() => finishArrivalFit(pending));
    }, 500);

    return () => clearTimeout(safetyTimer);
  }, [storeNodes, finishArrivalFit, publishFramed, placementPending, baseWaiting, autoPlacedCount, session]);

  // ReactFlow holds a fit until a node has been measured: one asked for on an empty canvas would
  // run on the first node added and frame it at 2x. With nothing to frame, a fit does nothing.
  const fitNodes = useCallback((options: FitViewOptions) => {
    if (reactFlow.getNodes().length > 0) void reactFlow.fitView(options);
  }, [reactFlow]);

  // The controls' Fit View button fits through ReactFlow itself: on an empty canvas its click stops
  // here, before the button sees it, for the same reason.
  const stopEmptyControlsFit = useCallback((e: React.MouseEvent) => {
    if (reactFlow.getNodes().length === 0 && (e.target as Element).closest('.react-flow__controls-fitview')) {
      e.stopPropagation();
    }
  }, [reactFlow]);

  const handleAutoLayout = useCallback(async () => {
    const navState = session.navigation.getState();
    const canvasId = navState.currentCanvasId;
    const loaded = session.file.getState().getCanvas(canvasId);
    if (!loaded) return;

    // A combined canvas: the base keeps its layout, only this project's nodes are laid out.
    // Before the base is ready, the same holds for a patch file's entries by the `add` rule.
    const combined = getCombined(session, canvasId);
    const project = session.file.getState().project;
    const patch = !combined && !!project && isPatchCanvas(project, canvasId);

    let positions: ReadonlyMap<string, { x: number; y: number }>;
    try {
      if (combined) {
        positions = await layoutAddedNodes(
          combined,
          session.base.getState().canvases.get(canvasId),
          canvasId,
          navState.breadcrumb,
          navState.parentEdges,
          layoutGroupsOf(getFrameModel(session, canvasId)),
        );
      } else if (patch) {
        positions = await layoutAddedEntries(
          loaded.data,
          (n) => isBaseOwnedEntry(project!, canvasId, n),
          session.placement.getState().displayed.get(canvasId),
          canvasId,
          navState.breadcrumb,
          navState.parentEdges,
        );
      } else {
        const input = buildLayoutInput(loaded.data, canvasId, navState.breadcrumb, navState.parentEdges);
        // Measured sizes go only with zones, so a canvas without them lays out as placement does.
        const groups = layoutGroupsOf(getFrameModel(session, canvasId));
        positions = (await computeLayout(input.canvas, {
          ghostNodes: input.ghostNodes,
          ghostEdges: input.ghostEdges,
          ...(groups.length > 0 ? { groups, sizes: session.nodeSize.getState().sizes.get(canvasId) } : {}),
        })).positions;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Auto layout failed:', err);
      session.canvas.getState().setLayoutError(`Layout failed: ${message}`);
      return;
    }

    session.canvas.getState().setLayoutError(null);
    applyLayout(session, canvasId, positions);

    // Fit view after layout settles
    requestAnimationFrame(() => fitNodes({ duration: viewportDuration(400), padding: 0.15 }));
  }, [fitNodes, session]);

  useCanvasKeyboard({ onOpenPalette: openPalette, onAutoLayout: handleAutoLayout, onGoUp: goUp });

  // -------------------------------------------------------------------------
  // Commands from the toolbars, menus and palette, sent through the session
  // -------------------------------------------------------------------------
  useEffect(
    () =>
      registerCanvasCommands(session.view, (c) => {
        switch (c.type) {
          case 'fit-view':
            fitNodes({ duration: viewportDuration(300) });
            break;
          case 'auto-layout':
            void handleAutoLayout();
            break;
          case 'open-palette':
            setPaletteMode(c.mode ?? 'default');
            openPalette(c.prefix ?? '');
            break;
        }
      }),
    [session, fitNodes, handleAutoLayout, openPalette],
  );

  // ---------------------------------------------------------------------------
  // Zoom tier tracking — updates CSS class on the wrapper for density control
  // ---------------------------------------------------------------------------
  const zoomTier = useCanvasStore((s) => s.zoomTier);

  // The flowing dash on async edges repaints each frame: held still while the viewport
  // moves or nodes drag (EdgeRenderer.css). Set on the DOM node, not in state, so a pan
  // start does not re-render the canvas.
  useSessionView(reactFlow, canvasRootRef);

  // Moving to another canvas replaces its nodes. A focused node or corner icon goes with them,
  // and focus would fall to the page, so Tab would start again from the top. It lands on the
  // canvas instead, where Tab reaches the breadcrumb and the new nodes. Two frames: the old
  // nodes leave in a render after the canvas id changes. Not on the first canvas shown.
  // In an embed, focus can fall to the box's shadow host instead of <body>: lost all the same.
  const shownCanvasRef = useRef(canvasId);
  useEffect(() => {
    if (shownCanvasRef.current === canvasId) return;
    shownCanvasRef.current = canvasId;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const root = canvasRootRef.current;
        if (root && isFocusLost(deepActiveElement(), root)) root.focus({ preventScroll: true });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [canvasId]);
  const setCanvasBusy = useCallback((flag: 'viewportMoving' | 'nodesDragging', on: boolean) => {
    const el = canvasRootRef.current;
    if (!el) return;
    if (on) {
      if (el.dataset[flag] !== 'true') el.dataset[flag] = 'true';
    } else delete el.dataset[flag];
  }, []);
  // A single wheel event pans with a move start but no move end (ReactFlow only ends a
  // scroll-pan from its second event on), so the flag also clears once the viewport has
  // been still for a moment. Every move event re-arms that timer.
  const moveSettleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onViewportMove = useCallback(() => {
    setCanvasBusy('viewportMoving', true);
    clearTimeout(moveSettleTimer.current);
    moveSettleTimer.current = setTimeout(() => setCanvasBusy('viewportMoving', false), 200);
  }, [setCanvasBusy]);
  const onMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    noteMoveStart(event);
    onViewportMove();
  }, [noteMoveStart, onViewportMove]);
  const onDragStart = useCallback(() => setCanvasBusy('nodesDragging', true), [setCanvasBusy]);
  const onDragStop = useCallback(() => setCanvasBusy('nodesDragging', false), [setCanvasBusy]);

  // Members aren't selected to make them follow: ReactFlow has collected what it drags before this
  // runs, and the user's selection would change. A selection drag calls this one too.
  const onNodeDragStart = useCallback(
    (_e: React.MouseEvent, node: RFNode<CanvasNodeData>, nodes: RFNode<CanvasNodeData>[]) => {
      onDragStart();
      followRef.current = null;
      const canvasId = session.navigation.getState().currentCanvasId;
      const model = getFrameModel(session, canvasId);
      // Worked out once: nothing else moves while one box is dragged.
      stackDropRef.current = model && nodes.length === 1 ? stackDropOf(session, canvasId, model, node.id) : undefined;
      if (!model) return;
      const dragged = new Set(nodes.map((n) => n.id));
      const stored = new Map(prevStoreNodesRef.current.map((n) => [n.id, n.position]));
      const origins = new Map<string, Point>();
      for (const id of dragged) {
        if (!model.frames.get(id)?.members.length) continue;
        for (const m of frameMemberIds(model, id)) {
          const at = stored.get(m);
          if (at && !dragged.has(m)) origins.set(m, at);
        }
      }
      if (origins.size > 0) followRef.current = { anchorId: node.id, anchorStart: node.position, origins };
    },
    [onDragStart, session],
  );
  // While one box is dragged, the node it would be merged into if dropped now is marked.
  const onNodeDrag = useCallback((_e: React.MouseEvent, node: RFNode<CanvasNodeData>) => {
    const drop = stackDropRef.current;
    session.canvas.getState().setJobDropTarget((drop && stackAt(drop, node.position)) ?? null);
  }, [session]);
  // A drag that moved nothing ends without a position change.
  const onNodeDragStop = useCallback(() => {
    followRef.current = null;
    stackDropRef.current = undefined;
    session.canvas.getState().setJobDropTarget(null);
    onDragStop();
  }, [onDragStop, session]);

  // A job dragged off its group and let go at `at` (window coordinates): over another node it may
  // move there, over the empty canvas it may become its own box, placed where it was let go.
  const finishJobDrop = useCallback((drag: JobDrag, at: Point) => {
    const root = canvasRootRef.current;
    const target = root && jobDropTargetOf(elementsAt(root, at.x, at.y), root.querySelector('.react-flow'));
    if (!target) return;
    const canvasId = session.navigation.getState().currentCanvasId;
    const ask = jobDropAsk(session, canvasId, drag, target, reactFlow.screenToFlowPosition(at));
    if (ask) void finishJobEdit(canvasId, ask);
  }, [finishJobEdit, reactFlow, session]);
  useJobDrag(finishJobDrop);

  const onMoveEnd = useCallback((_event: unknown, viewport: Viewport) => {
    clearTimeout(moveSettleTimer.current);
    setCanvasBusy('viewportMoving', false);
    const tier = zoomToTier(viewport.zoom);
    session.canvas.getState().setZoomTier(tier);
  }, [setCanvasBusy, session]);

  const {
    onNodeClick, onEdgeClick,
    onConnect, onConnectStart, onConnectEnd, onPaneClick,
  } = useCanvasInteractions();

  // The canvas a click gesture began on, read as its first press lands (capture phase: a node's
  // drag handler stops the event from going further). When a subsystem's count icon dives in,
  // the rest of a double-click on it can land on the canvas it opened (at once under reduced
  // motion). There its second click opens no icon, and the double-click doesn't dive again.
  // A second click on the canvas it began on still counts: a tap on the "…" and then on the
  // icon in its place make one double-tap.
  const gestureCanvasRef = useRef<string | null>(null);
  const onMouseDownCapture = useCallback((event: React.MouseEvent) => {
    if (event.detail <= 1) gestureCanvasRef.current = session.navigation.getState().currentCanvasId;
  }, [session]);

  // A click on a corner icon opens what it stands for; a multi-select click keeps its meaning.
  const onNodeClickOrBadge = useCallback((event: React.MouseEvent, node: RFNode<CanvasNodeData>) => {
    const strayClick = event.detail > 1 && gestureCanvasRef.current !== session.navigation.getState().currentCanvasId;
    const badge = isMultiSelectClick(event) || strayClick ? null : badgeKindAt(event.target);
    if (!badge) {
      onNodeClick(event, node);
      // Below the breakpoint, the node still selected brings back the details its user closed.
      const ui = useUiStore.getState();
      if (ui.rightPanelOverlay && !ui.focusMode && session.canvas.getState().selectedNodeIds.has(node.id)) {
        ui.setRightOverlayOpen(true);
      }
      return;
    }
    if (badge === 'children') {
      diveIn(node.id, node.position);
      return;
    }
    session.canvas.getState().selectNodes([node.id]);
    const ui = useUiStore.getState();
    ui.setRightPanelMode('details');
    ui.openRightPanel();
    // Only a typed node's panel has the tabs; a request nothing reads would open the next node on it.
    if (hasNodeType((node.data as CanvasNodeData).node)) ui.setDetailPanelTab(badge);
  }, [onNodeClick, diveIn, session]);

  // Below the breakpoint, the edge still selected brings back the details its user closed, as a node does: a click on
  // the edge a walk step selected opens them too.
  const onEdgeClickOrDetails = useCallback((event: React.MouseEvent, rfEdge: RFEdge<CanvasEdgeData>) => {
    onEdgeClick(event, rfEdge);
    const edge = rfEdge.data?.edge;
    const ui = useUiStore.getState();
    if (edge && ui.rightPanelOverlay && !ui.focusMode && session.canvas.getState().selectedEdgeKeys.has(edgeRefKey(edge))) {
      ui.setRightOverlayOpen(true);
    }
  }, [onEdgeClick, session]);

  // A double-click, or a double-tap, on a node with children dives into it.
  const diveIntoRef = useCallback((node: RFNode<CanvasNodeData>) => {
    if ((node.data as CanvasNodeData).isRef) diveIn(node.id, node.position);
  }, [diveIn]);

  const onNodeDoubleClick = useCallback((_: React.MouseEvent, node: RFNode<CanvasNodeData>) => {
    if (gestureCanvasRef.current !== session.navigation.getState().currentCanvasId) return;
    diveIntoRef(node);
  }, [diveIntoRef, session]);

  // Stands in for ReactFlow's double-click zoom (switched off below), whose
  // fixed 250 ms d3 tween ignores reduced motion (R6): `factor` around a point on the pane.
  const zoomAt = useCallback((pane: Element, clientX: number, clientY: number, factor: number) => {
    const { minZoom, maxZoom } = rfStore.getState();
    const rect = pane.getBoundingClientRect();
    const next = zoomAroundPoint(
      reactFlow.getViewport(),
      { x: clientX - rect.left, y: clientY - rect.top },
      factor,
      { minZoom, maxZoom },
    );
    // 'linear' keeps the point under the cursor in place for the whole tween;
    // the default path lets it drift and come back.
    void reactFlow.setViewport(next, { duration: viewportDuration(250), interpolate: 'linear' });
  }, [reactFlow, rfStore]);

  // The zoom Fit View would land on, by its own sums: the nodes it frames (measured, not hidden)
  // and its default padding. Null when there is nothing to frame.
  const fitZoom = useCallback((): number | null => {
    const { nodeLookup, width, height, minZoom, maxZoom } = rfStore.getState();
    const framed = [...nodeLookup.values()].filter((n) => n.measured.width && n.measured.height && !n.hidden);
    if (framed.length === 0) return null;
    const bounds = reactFlow.getNodesBounds(framed.map((n) => n.id));
    return getViewportForBounds(bounds, width, height, minZoom, maxZoom, 0.1).zoom;
  }, [reactFlow, rfStore]);

  // A double-tap or double-click on the empty pane zooms in x2 around the point, or runs Fit View
  // once zoomed in past it (paneDoubleTap).
  const doubleTapPane = useCallback((pane: Element, clientX: number, clientY: number) => {
    if (paneDoubleTap(reactFlow.getViewport().zoom, fitZoom(), rfStore.getState().maxZoom) === 'fit') {
      fitNodes({ duration: viewportDuration(300) });
    } else {
      zoomAt(pane, clientX, clientY, 2);
    }
  }, [fitNodes, fitZoom, reactFlow, rfStore, zoomAt]);

  // On this canvas's empty pane only; Shift zooms out x0.5 instead.
  const onPaneDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    // Not a node, edge or control, nor the pane of a subsystem preview inside a node.
    if (!target.classList.contains('react-flow__pane') || target.closest('.react-flow') !== e.currentTarget) return;
    if (e.ctrlKey) return; // d3-zoom's filter skips Ctrl-double-click as well
    if (e.shiftKey) zoomAt(target, e.clientX, e.clientY, 0.5);
    else doubleTapPane(target, e.clientX, e.clientY);
  }, [doubleTapPane, zoomAt]);

  // -------------------------------------------------------------------------
  // Context menu state
  // -------------------------------------------------------------------------
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Ref-based flag so the pane click guard can read the current open state
  // without a stale closure (state reads in useCallback would go stale).
  const contextMenuOpenRef = useRef(false);
  useEffect(() => {
    contextMenuOpenRef.current = contextMenu !== null;
  }, [contextMenu]);

  const closeMenu = useCallback(() => setContextMenu(null), []);

  // Guard against ReactFlow's onPaneClick firing through an open context menu
  // overlay and inadvertently clearing the selection. When the menu is open,
  // consume the click by closing the menu instead of passing it to the canvas.
  const onPaneClickGuarded = useCallback(() => {
    if (contextMenuOpenRef.current) {
      setContextMenu(null);
      return;
    }
    onPaneClick();
  }, [onPaneClick]);

  const onPaneContextMenu = useCallback((e: React.MouseEvent | MouseEvent) => {
    e.preventDefault();
    setContextMenu({ target: { kind: 'canvas' }, x: e.clientX, y: e.clientY });
  }, []);

  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent | MouseEvent, node: RFNode<CanvasNodeData>) => {
      e.preventDefault();
      // The selection stays as it was: each menu action names the node it acts on.
      const nodeData = node.data as CanvasNodeData;
      const target = nodeData.isRef
        ? { kind: 'refNode' as const, nodeId: node.id, nodeData }
        : { kind: 'inlineNode' as const, nodeId: node.id, nodeData };
      setContextMenu({ target, x: e.clientX, y: e.clientY });
    },
    [],
  );

  const onEdgeContextMenu = useCallback(
    (e: React.MouseEvent | MouseEvent, edge: RFEdge<CanvasEdgeData>) => {
      e.preventDefault();
      const edgeData = edge.data as CanvasEdgeData;
      setContextMenu({ target: { kind: 'edge', edgeData }, x: e.clientX, y: e.clientY });
    },
    [],
  );

  // -------------------------------------------------------------------------
  // Touch: a finger reaches what a mouse does. A long-press opens the context menu of what is
  // under the finger, where it is. A double-tap dives or zooms as a double-click does, for
  // browsers that send no dblclick for one; where they do, the detector stands down.
  // -------------------------------------------------------------------------
  const onLongPress = useEffectEvent((e: PointerEvent) => {
    const root = canvasRootRef.current;
    const item = root && canvasItemAt(root, elementAt(root, e.clientX, e.clientY));
    if (item?.kind === 'pane') {
      onPaneContextMenu(e);
    } else if (item?.kind === 'node') {
      const node = reactFlow.getNode(item.id) as RFNode<CanvasNodeData> | undefined;
      if (node) onNodeContextMenu(e, node);
    } else if (item?.kind === 'edge') {
      const edge = reactFlow.getEdge(item.id) as RFEdge<CanvasEdgeData> | undefined;
      if (edge) onEdgeContextMenu(e, edge);
    }
  });

  // The detector pairs only two taps on one node of the canvas shown as each went down, or on one
  // element elsewhere, so both were on this canvas: that stands in for the guard a double-click gets
  // from the canvas its first press began on (gestureCanvasRef).
  const onDoubleTap = useEffectEvent((e: PointerEvent) => {
    const root = canvasRootRef.current;
    const target = eventOrigin(e) as Element;
    const item = root && canvasItemAt(root, target);
    if (item?.kind === 'pane') {
      doubleTapPane(target, e.clientX, e.clientY);
    } else if (item?.kind === 'node') {
      const node = reactFlow.getNode(item.id) as RFNode<CanvasNodeData> | undefined;
      if (node) diveIntoRef(node);
    }
  });

  useEffect(() => {
    const root = canvasRootRef.current;
    if (!root) return;
    return attachTouchGestures(root, {
      onLongPress: (e) => onLongPress(e),
      onDoubleTap: (e) => onDoubleTap(e),
      // Two taps on one node pair wherever on it they land: its icon, then its name.
      tapTarget: (target) => {
        const item = target instanceof Element ? canvasItemAt(root, target) : null;
        return item?.kind === 'node' ? `${session.navigation.getState().currentCanvasId}\n${item.id}` : target;
      },
    });
  }, [session]);

  // -------------------------------------------------------------------------
  // Menu action handlers
  // -------------------------------------------------------------------------

  const handleCanvasFitView = useCallback(() => {
    fitNodes({ duration: viewportDuration(300) });
  }, [fitNodes]);

  const handleNodeEditProperties = useCallback((nodeId: string) => {
    session.canvas.getState().selectNodes([nodeId]);
    useUiStore.getState().openRightPanel();
  }, [session]);

  const handleNodeAddNote = useCallback((nodeId: string) => {
    // Select the node and open the right panel — Notes tab switching is a
    // future enhancement (the panel defaults to the Properties tab for now).
    session.canvas.getState().selectNodes([nodeId]);
    useUiStore.getState().openRightPanel();
  }, [session]);

  const handleNodeDelete = useCallback((nodeId: string) => {
    const canvasId = session.navigation.getState().currentCanvasId;
    const canvas = session.file.getState().getCanvas(canvasId);
    const node = canvas?.data.nodes?.find((n) => n.id === nodeId);
    const label = (node && 'displayName' in node ? node.displayName : node?.id) ?? 'this node';
    setPendingDelete({
      label,
      action: () => {
        session.canvas.getState().selectNodes([nodeId]);
        session.canvas.getState().deleteSelection(canvasId);
      },
    });
  }, [session]);

  const handleRefNodeDiveIn = useCallback((nodeId: string) => {
    diveIn(nodeId);
  }, [diveIn]);

  const handleEdgeEdit = useCallback((edgeData: CanvasEdgeData) => {
    session.canvas.getState().selectEdge(edgeData.edge);
    useUiStore.getState().openRightPanel();
  }, [session]);

  const handleEdgeDelete = useCallback((edgeData: CanvasEdgeData) => {
    const canvasId = session.navigation.getState().currentCanvasId;
    const { from, to } = edgeData.edge;
    const label = edgeLabelOf(from, to);
    setPendingDelete({
      label,
      action: () => {
        session.graph.getState().removeEdge(canvasId, edgeData.edge);
      },
    });
  }, [session]);

  return (
    <div
      ref={canvasRootRef}
      data-testid="main-canvas"
      // Focusable from script only: see the focus kept after moving to another canvas.
      tabIndex={-1}
      className={`relative h-full w-full outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring zoom-tier-${zoomTier}`}
      onClickCapture={stopEmptyControlsFit}
      onMouseDownCapture={onMouseDownCapture}
      // What selects a node decides how long the details panel, opening over the canvas, lets input through.
      onPointerDownCapture={(e) => noteCanvasPointer(e.pointerType)}
    >
      <Breadcrumb />
      <UnavailableCanvas />
      <DiffFilterBar />
      <ChangeList />
      <ReactFlow
        nodes={rfNodes}
        edges={edges}
        onSelectionStart={onSelectionStart}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        proOptions={{ hideAttribution: true }}
        // Disable ReactFlow's internal Backspace/Delete handler. Our own
        // useCanvasKeyboard hook handles deletion with a confirmation dialog;
        // ReactFlow's default would dispatch 'remove' NodeChanges that would
        // visually remove a node from rfNodes without committing through the
        // engine — exactly the symptom of the disappearing-node bug if a stray
        // Backspace fires (e.g., WKWebView synthesizing it from gestures).
        deleteKeyCode={null}
        // Shift-click adds a node to the selection, as Cmd-click (Ctrl-click off a Mac) does. A box is
        // a plain drag on the empty canvas in Select mode, and no key draws one: with Shift as the box
        // key, a Shift-press on a node that moves a pixel would start a box and lose the click.
        multiSelectionKeyCode={MULTI_SELECT_KEYS}
        selectionKeyCode={null}
        // A view-only project can't move, connect or box-select anything, so every drag pans (one finger or the mouse).
        panOnDrag={!writable || toolMode === 'pan' ? true : [1, 2]}
        // In an embed the host page keeps the wheel and the pinch until a click inside the box.
        panOnScroll={active}
        zoomOnScroll={false}
        zoomOnPinch={active}
        preventScrolling={active}
        zoomOnDoubleClick={false}
        onDoubleClick={onPaneDoubleClick}
        nodesDraggable={writable && toolMode === 'select'}
        nodesConnectable={writable && toolMode === 'select'}
        selectionOnDrag={writable && toolMode === 'select'}
        onNodesChange={onNodesChange}
        onSelectionChange={onSelectionChange}
        onMoveStart={onMoveStart}
        onMove={onViewportMove}
        onMoveEnd={onMoveEnd}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        onSelectionDragStart={onDragStart}
        onSelectionDragStop={onDragStop}
        onNodeClick={onNodeClickOrBadge}
        onNodeDoubleClick={onNodeDoubleClick}
        onEdgeClick={onEdgeClickOrDetails}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        onPaneClick={onPaneClickGuarded}
        onPaneContextMenu={onPaneContextMenu}
        onNodeContextMenu={onNodeContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
        <Controls onZoomIn={viewportTouched} onZoomOut={viewportTouched} onFitView={viewportTouched} />
      </ReactFlow>

      <CanvasKey />

      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          onClose={closeMenu}
          onCanvasFitView={handleCanvasFitView}
          onNodeEditProperties={handleNodeEditProperties}
          onNodeAddNote={handleNodeAddNote}
          onNodeDelete={handleNodeDelete}
          onRefNodeDiveIn={handleRefNodeDiveIn}
          onEdgeEdit={handleEdgeEdit}
          onEdgeDelete={handleEdgeDelete}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        initialInput={paletteInitial}
        mode={paletteMode}
        onSelectSubsystemType={(type) => setSubsystemType(type)}
      />

      {subsystemType && (
        <CreateSubsystemDialog
          open={!!subsystemType}
          type={subsystemType}
          onClose={() => setSubsystemType(null)}
        />
      )}

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Delete</AlertDialogTitle>
            <AlertDialogDescription>
              Delete <strong>{pendingDelete?.label}</strong>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                pendingDelete?.action();
                setPendingDelete(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ZoneMoveDialog />
      <JobDialog />
      <JobDragGhost />
    </div>
  );
}
