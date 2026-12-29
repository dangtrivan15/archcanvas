import { describe, it, expect, beforeEach } from 'vitest';
import { act, screen } from '@testing-library/react';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { JobDragGhost } from '@/components/canvas/JobDragGhost';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../../helpers/session';
import { stackRegistry } from '../../../helpers/stackTypes';

const ROOT = ROOT_CANVAS_KEY;
let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.types.setState({ registry: stackRegistry() });
  const loaded = {
    filePath: 'archcanvas/main.yaml',
    data: {
      nodes: [{
        id: 'pg',
        type: 'test-stack/server',
        jobs: [{ type: 'data/database', name: 'database' }, { type: 'ai/vector-store', name: 'vectors', displayName: 'Embeddings' }],
      }],
    } as unknown as Canvas,
  };
  session.file.setState({
    project: { root: loaded, canvases: new Map([[ROOT, loaded]]), byFile: new Map([[loaded.filePath, loaded]]), errors: [] } as never,
    dirtyCanvases: new Set(),
  });
});

describe('JobDragGhost', () => {
  it("draws the dragged job's label at the pointer, and nothing once the drag ends", () => {
    renderInSession(<JobDragGhost />, session);
    expect(screen.queryByTestId('job-drag-ghost')).toBeNull();

    act(() => session.canvas.getState().startJobDrag({ nodeId: 'pg', job: 'vectors', x: 120, y: 80 }));
    const ghost = screen.getByTestId('job-drag-ghost');
    expect(ghost).toHaveTextContent('Vector Store · Embeddings');
    expect(ghost.style.left).toBe('120px');
    expect(ghost.style.top).toBe('80px');

    act(() => session.canvas.getState().moveJobDrag(150, 90));
    expect(screen.getByTestId('job-drag-ghost').style.left).toBe('150px');

    act(() => session.canvas.getState().endJobDrag());
    expect(screen.queryByTestId('job-drag-ghost')).toBeNull();
  });
});
