import type { Canvas } from '@/types';
import type { CanvasDiff, ProjectDiff } from './types';

export interface ChangeCounts {
  added: number;
  removed: number;
  modified: number;
}

function refIds(canvas: Canvas | undefined): string[] {
  const ids: string[] = [];
  for (const node of canvas?.nodes ?? []) {
    if ('ref' in node && typeof node.ref === 'string') ids.push(node.id);
  }
  return ids;
}

/**
 * The ids of the ref nodes on a canvas, which are also the ids of the canvases they open: the
 * current version's first, in its order, then the ones only the base version has.
 */
export function childCanvasIds(
  base: ReadonlyMap<string, Canvas>,
  current: ReadonlyMap<string, Canvas>,
  canvasId: string,
): string[] {
  return [...new Set([...refIds(current.get(canvasId)), ...refIds(base.get(canvasId))])];
}

function ownCounts(diff: CanvasDiff | undefined): ChangeCounts {
  const counts: ChangeCounts = { added: 0, removed: 0, modified: 0 };
  if (!diff) return counts;
  for (const entry of [...diff.nodes.values(), ...diff.edges.values()]) {
    if (entry.status === 'added' || entry.status === 'removed' || entry.status === 'modified') {
      counts[entry.status]++;
    }
  }
  return counts;
}

/**
 * For each canvas, the nodes and edges added, removed or modified on it and on every canvas below
 * it. The walk follows ref nodes through both maps, so a change deep below an unchanged canvas
 * still reaches the canvases above it. A canvas already on the walk's path adds nothing, which
 * ends a ref cycle. Canvases with nothing changed anywhere below them have no entry.
 */
export function nestedCounts(
  diff: ProjectDiff,
  base: ReadonlyMap<string, Canvas>,
  current: ReadonlyMap<string, Canvas>,
): Map<string, ChangeCounts> {
  const result = new Map<string, ChangeCounts>();
  const onPath = new Set<string>();

  const total = (canvasId: string): ChangeCounts => {
    const done = result.get(canvasId);
    if (done) return done;
    const sum = ownCounts(diff.canvases.get(canvasId));
    if (onPath.has(canvasId)) return { added: 0, removed: 0, modified: 0 };
    onPath.add(canvasId);
    for (const child of childCanvasIds(base, current, canvasId)) {
      if (!base.has(child) && !current.has(child)) continue;
      const c = total(child);
      sum.added += c.added;
      sum.removed += c.removed;
      sum.modified += c.modified;
    }
    onPath.delete(canvasId);
    result.set(canvasId, sum);
    return sum;
  };

  for (const id of new Set([...base.keys(), ...current.keys(), ...diff.canvases.keys()])) total(id);
  for (const [id, c] of result) if (c.added + c.removed + c.modified === 0) result.delete(id);
  return result;
}
