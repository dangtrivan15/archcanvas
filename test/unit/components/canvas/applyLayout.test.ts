import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import type { Point } from '@/core/frames/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { applyLayout } from '@/components/canvas/applyLayout';
import { createTestSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

const ROOT = ROOT_CANVAS_KEY;
const svc = (id: string, x: number, y: number) => ({ id, type: 'compute/service', position: { x, y } });

function open(own: Canvas) {
  const loaded = { filePath: 'archcanvas/main.yaml', data: own };
  session.file.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT, loaded]]),
      byFile: new Map([['archcanvas/main.yaml', loaded]]),
      errors: [],
    } as never,
    dirtyCanvases: new Set(),
  });
  session.base.getState().reset();
}

const pos = (id: string) =>
  session.file.getState().getCanvas(ROOT)!.data.nodes!.find((n) => n.id === id)!.position as Point | undefined;

describe('applyLayout', () => {
  beforeEach(() => {
    session.history.getState().clear();
    session.placement.getState().reset();
    session.nodeSize.getState().reset();
  });

  it('pushes out a node the layout leaves inside a frame, in the same undo step, and writes no ghost', () => {
    open({ nodes: [{ id: 'vendor', type: 'zone/vendor', contains: ['svc'] }, svc('svc', 0, 0), svc('other', 400, 0)] } as Canvas);

    // svc at (300, 0) is drawn unmeasured (120 × 52), so vendor's frame spans x 276 to 444 and covers other.
    applyLayout(session, ROOT, new Map([['__ghost__up', { x: 0, y: 0 }], ['svc', { x: 300, y: 0 }], ['other', { x: 400, y: 0 }]]));

    expect(pos('svc')).toEqual({ x: 300, y: 0 });
    const other = pos('other')!;
    const clear = other.x >= 444 || other.x + 120 <= 276 || other.y >= 40 || other.y + 52 <= -36;
    expect(clear, JSON.stringify(other)).toBe(true);
    expect(session.history.getState().undoStack).toHaveLength(1);

    session.history.getState().undo();
    expect(pos('svc')).toEqual({ x: 0, y: 0 });
    expect(pos('other')).toEqual({ x: 400, y: 0 });
  });
});
