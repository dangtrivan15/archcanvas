import type { Canvas, PatchCanvas } from '../../types';
import { applyPatch, baseProvenance, type CanvasProvenance, type Origin, type Touch } from '../../storage/patch';
import type { LoadIssue } from '../../storage/fileResolver';
import { diffCanvas } from '../diff/engine';
import type { CanvasDiff } from '../diff/types';

/** What a mark shows: untouched base, a base item this project changed, or an item this project added. */
export type Origin3 = 'base' | 'changed' | 'added';

/** One canvas of an extending project, seen as the base with this project's patch applied. */
export interface Combined {
  canvas: Canvas;
  provenance: CanvasProvenance;
  issues: LoadIssue[];
  /** Base against combined, position ignored. Removed items appear here and nowhere else. */
  diff: CanvasDiff;
}

const EMPTY: Canvas = { nodes: [], edges: [], entities: [] } as unknown as Canvas;

/** The project name patch results carry as the last toucher; marks never read it. */
const SELF = 'self';

/** Every item of `canvas` written by this project. */
function addedProvenance(canvas: Canvas): CanvasProvenance {
  const prov = baseProvenance(canvas, SELF);
  const added = (m: Map<string, Touch>) => {
    for (const [k, t] of m) m.set(k, { ...t, origin: 'added' });
  };
  added(prov.nodes);
  added(prov.edges);
  added(prov.entities);
  return prov;
}

/**
 * Applies this project's canvas file over the base canvas it belongs to.
 *
 * Pure. Returns undefined when there is nothing to show: neither file, or a
 * patch with no base to apply it to.
 */
export function composeCanvas(p: {
  canvasId: string;
  baseName: string;
  base?: Canvas;
  /** `referenced`: some canvas of this project names the file in a `ref`. */
  own?: { data: Canvas; filePath: string; isPatch: boolean; referenced?: boolean };
}): Combined | undefined {
  const { canvasId, baseName, base, own } = p;
  if (!base && !own) return undefined;

  if (base && !own) {
    return {
      canvas: base,
      provenance: baseProvenance(base, baseName),
      issues: [],
      diff: diffCanvas(base, base, canvasId),
    };
  }
  if (!own) return undefined;

  // A file the base also has a canvas for, which no `ref` names, is not this project's
  // patch (an orphan of an undone first edit): the base shows as it is. One an `add: true`
  // ref names is a subsystem this project adds, and stays a full canvas.
  if (base && !own.isPatch && !own.referenced) {
    return { canvas: base, provenance: baseProvenance(base, baseName), issues: [], diff: diffCanvas(base, base, canvasId) };
  }
  if (!own.isPatch || !base) {
    if (own.isPatch) return undefined;
    // A subsystem this project adds owes nothing to a base canvas of the same id.
    return {
      canvas: own.data,
      provenance: addedProvenance(own.data),
      issues: [],
      diff: diffCanvas(EMPTY, own.data, canvasId),
    };
  }

  const result = applyPatch(base, own.data as unknown as PatchCanvas, baseProvenance(base, baseName), {
    project: SELF,
    file: own.filePath,
  });
  return {
    canvas: result.canvas,
    provenance: result.provenance,
    issues: result.issues,
    diff: diffCanvas(base, result.canvas, canvasId),
  };
}

const originOf = (o: Origin | undefined): Origin3 =>
  o === 'added' ? 'added' : o === 'enriched' || o === 'replaced' ? 'changed' : 'base';

export function nodeOrigin(c: Combined, nodeId: string): Origin3 {
  return originOf(c.provenance.nodes.get(nodeId)?.origin);
}

/** Whether the combined canvas's node `id` is the base's (untouched or changed) rather than this project's. */
export function isBaseNode(c: Combined, id: string): boolean {
  return c.provenance.nodes.has(id) && nodeOrigin(c, id) !== 'added';
}

/** `edgeKey` is `edgeKeyOf(from, to)`: the two nodes, each followed by `[job]` and `#port` when the end names them. */
export function edgeOrigin(c: Combined, edgeKey: string): Origin3 {
  return originOf(c.provenance.edges.get(edgeKey)?.origin);
}

export function entityOrigin(c: Combined, name: string): Origin3 {
  return originOf(c.provenance.entities.get(name)?.origin);
}
