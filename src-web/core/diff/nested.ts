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

/** Every node and edge of a canvas counted as one status, for the contents of an added or removed subsystem. */
function wholeCounts(canvas: Canvas | undefined, status: 'added' | 'removed'): ChangeCounts {
  const counts: ChangeCounts = { added: 0, removed: 0, modified: 0 };
  counts[status] = (canvas?.nodes?.length ?? 0) + (canvas?.edges?.length ?? 0);
  return counts;
}

/**
 * For each canvas, the nodes and edges added, removed or modified on it and on every canvas below
 * it, each distinct canvas counted once however many parents reach it, and a ref cycle counted
 * the same from any canvas on it. The walk follows ref nodes through both maps, so a change deep
 * below an unchanged canvas still reaches the canvases above it. Below a ref node that is itself
 * added or removed, every node and edge counts as added (from the current map) or removed (from
 * the base map) whatever the diff holds for that canvas, since an extending project keeps its
 * base canvases in both maps; a canvas also reached through a live ref counts by its diff entries.
 * Canvases with nothing changed anywhere below them have no entry.
 */
export function nestedCounts(
  diff: ProjectDiff,
  base: ReadonlyMap<string, Canvas>,
  current: ReadonlyMap<string, Canvas>,
): Map<string, ChangeCounts> {
  const result = new Map<string, ChangeCounts>();
  const exists = (id: string) => base.has(id) || current.has(id);

  const total = (startId: string): ChangeCounts => {
    const sum: ChangeCounts = { added: 0, removed: 0, modified: 0 };
    const add = (c: ChangeCounts) => {
      sum.added += c.added;
      sum.removed += c.removed;
      sum.modified += c.modified;
    };

    const live = new Set<string>();
    const ghostRoots: Array<{ id: string; status: 'added' | 'removed' }> = [];
    const walkLive = (id: string) => {
      if (live.has(id)) return;
      live.add(id);
      add(ownCounts(diff.canvases.get(id)));
      for (const child of childCanvasIds(base, current, id)) {
        if (!exists(child)) continue;
        const status = diff.canvases.get(id)?.nodes.get(child)?.status;
        if (status === 'added' || status === 'removed') ghostRoots.push({ id: child, status });
        else walkLive(child);
      }
    };
    walkLive(startId);

    const ghost = new Set<string>();
    const walkGhost = (id: string, status: 'added' | 'removed') => {
      if (live.has(id) || ghost.has(id)) return;
      ghost.add(id);
      const map = status === 'added' ? current : base;
      add(wholeCounts(map.get(id), status));
      for (const child of refIds(map.get(id))) if (exists(child)) walkGhost(child, status);
    };
    for (const g of ghostRoots) walkGhost(g.id, g.status);
    return sum;
  };

  for (const id of new Set([...base.keys(), ...current.keys(), ...diff.canvases.keys()])) {
    const sum = total(id);
    if (sum.added + sum.removed + sum.modified > 0) result.set(id, sum);
  }
  return result;
}
