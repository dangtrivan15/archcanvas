import type { Canvas, Edge } from '@/types';
import { edgeKey } from './engine';
import { childCanvasIds } from './nested';
import type { CanvasDiff, ProjectDiff, PropertyDiff } from './types';

export type StepStatus = 'added' | 'removed' | 'modified';

export type DiffStep =
  | { kind: 'node'; canvasId: string; path: string[]; nodeId: string; status: StepStatus; subsystem: boolean; properties: PropertyDiff[] }
  | { kind: 'edge'; canvasId: string; path: string[]; edge: Edge; status: StepStatus; properties: PropertyDiff[] };

/** A host's reason for a change, addressed the way the host addresses it. */
export interface ChangeNote {
  address: string;
  why: string;
}

export interface NotedStep {
  step: DiffStep;
  why?: string;
}

const isStep = (status: string): status is StepStatus =>
  status === 'added' || status === 'removed' || status === 'modified';

/** The steps one canvas contributes: nodes (current order, then removed), then edges the same way. */
function canvasSteps(
  canvasId: string,
  path: string[],
  diff: CanvasDiff,
  base: Canvas | undefined,
  current: Canvas | undefined,
): DiffStep[] {
  const steps: DiffStep[] = [];
  const pushNode = (node: { id: string }, wanted: (s: StepStatus) => boolean) => {
    const entry = diff.nodes.get(node.id);
    if (!entry || !isStep(entry.status) || !wanted(entry.status)) return;
    steps.push({
      kind: 'node',
      canvasId,
      path,
      nodeId: node.id,
      status: entry.status,
      subsystem: 'ref' in node && typeof node.ref === 'string',
      properties: entry.properties,
    });
  };
  for (const node of current?.nodes ?? []) pushNode(node, (s) => s !== 'removed');
  for (const node of base?.nodes ?? []) pushNode(node, (s) => s === 'removed');

  const emitted = new Set<string>();
  const pushEdge = (edge: Edge, wanted: (s: StepStatus) => boolean) => {
    const key = edgeKey(edge);
    const entry = diff.edges.get(key);
    if (!entry || !isStep(entry.status) || !wanted(entry.status) || emitted.has(key)) return;
    emitted.add(key);
    steps.push({ kind: 'edge', canvasId, path, edge, status: entry.status, properties: entry.properties });
  };
  for (const edge of current?.edges ?? []) pushEdge(edge, (s) => s !== 'removed');
  for (const edge of base?.edges ?? []) pushEdge(edge, (s) => s === 'removed');
  return steps;
}

/**
 * Every added, removed or modified node and edge as one step, depth-first from the root: a
 * canvas's own steps, then each child canvas in ref-node order. The walk follows ref nodes
 * through both maps, so a change below an unchanged canvas is still reached. An added or removed
 * subsystem is one step on its ref node and nothing below it is listed, but a canvas that a live
 * ref also reaches is still walked there. Each step's `path` is the canvas ids from the root's
 * child down to its canvas (`[]` on the root), as the walk first reached it. Canvases the root does not reach are not listed, since
 * the box cannot navigate to them.
 */
export function diffSteps(
  diff: ProjectDiff,
  base: ReadonlyMap<string, Canvas>,
  current: ReadonlyMap<string, Canvas>,
  rootId: string,
): DiffStep[] {
  const steps: DiffStep[] = [];
  const visited = new Set<string>();
  const hidden = new Set<string>();

  const hide = (canvasId: string) => {
    if (hidden.has(canvasId)) return;
    hidden.add(canvasId);
    for (const child of childCanvasIds(base, current, canvasId)) hide(child);
  };

  const visit = (canvasId: string, path: string[]) => {
    if (visited.has(canvasId)) return;
    if (!base.has(canvasId) && !current.has(canvasId) && !diff.canvases.has(canvasId)) return;
    visited.add(canvasId);
    const canvasDiff = diff.canvases.get(canvasId);
    if (canvasDiff) {
      steps.push(...canvasSteps(canvasId, path, canvasDiff, base.get(canvasId), current.get(canvasId)));
    }
    for (const child of childCanvasIds(base, current, canvasId)) {
      const status = canvasDiff?.nodes.get(child)?.status;
      if (status === 'added' || status === 'removed') hide(child);
      else visit(child, [...path, child]);
    }
  };

  visit(rootId, []);
  return steps;
}

/**
 * Puts the steps the notes name first, in the notes' order, each with its reason; the rest follow
 * in their given order. A note claims the first step with an equal address that no earlier note
 * claimed; a note that claims none is returned in `skipped`.
 */
export function withNotes(
  steps: readonly DiffStep[],
  notes: readonly ChangeNote[],
  addressOf: (step: DiffStep) => string,
): { steps: NotedStep[]; skipped: ChangeNote[] } {
  const addresses = steps.map(addressOf);
  const claimed = new Set<number>();
  const noted: NotedStep[] = [];
  const skipped: ChangeNote[] = [];
  for (const note of notes) {
    const index = addresses.findIndex((address, i) => !claimed.has(i) && address === note.address);
    if (index < 0) {
      skipped.push(note);
      continue;
    }
    claimed.add(index);
    noted.push({ step: steps[index], why: note.why });
  }
  const rest = steps.flatMap((step, i) => (claimed.has(i) ? [] : [{ step }]));
  return { steps: [...noted, ...rest], skipped };
}
