import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { memorySource } from '@/platform/projectSource';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});


function yamlOf(data: Record<string, unknown>): string {
  return serializeCanvas(data as any);
}

function createSeededFs(): InMemoryFileSystem {
  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': yamlOf({
      apiVersion: 'archcanvas/v1',
      project: { name: 'Test' },
      nodes: [{ id: 'db', type: 'data/database' }],
    }),
  });
  return fs;
}

describe('fileStore.registerCanvas', () => {
  beforeEach(async () => {
    session.file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      fs: null,
    });
    const fs = createSeededFs();
    await session.file.getState().openProject(memorySource(fs));
  });

  it('registers a new canvas and returns ok', () => {
    const result = session.file.getState().registerCanvas(
      'order-svc',
      'archcanvas/order-svc.yaml',
      { id: 'order-svc', type: 'compute/service', displayName: 'Order Service', nodes: [], edges: [] },
    );
    expect(result).toEqual({ ok: true });
  });

  it('makes the canvas retrievable via getCanvas', () => {
    session.file.getState().registerCanvas(
      'order-svc',
      'archcanvas/order-svc.yaml',
      { id: 'order-svc', type: 'compute/service', displayName: 'Order Service', nodes: [], edges: [] },
    );
    const canvas = session.file.getState().getCanvas('order-svc');
    expect(canvas).toBeDefined();
    expect(canvas!.data.displayName).toBe('Order Service');
    expect(canvas!.filePath).toBe('archcanvas/order-svc.yaml');
  });

  it('marks the new canvas as dirty', () => {
    session.file.getState().registerCanvas(
      'order-svc',
      'archcanvas/order-svc.yaml',
      { id: 'order-svc', type: 'compute/service', nodes: [], edges: [] },
    );
    expect(session.file.getState().dirtyCanvases.has('order-svc')).toBe(true);
  });

  it('sets data.id on the registered canvas', () => {
    session.file.getState().registerCanvas(
      'order-svc',
      'archcanvas/order-svc.yaml',
      { id: 'order-svc', type: 'compute/service', nodes: [], edges: [] },
    );
    expect(session.file.getState().getCanvas('order-svc')!.data.id).toBe('order-svc');
  });

  it('returns error when canvasId already exists', () => {
    // Register once
    session.file.getState().registerCanvas(
      'order-svc',
      'archcanvas/order-svc.yaml',
      { id: 'order-svc', type: 'compute/service', nodes: [], edges: [] },
    );
    // Register again with same ID
    const result = session.file.getState().registerCanvas(
      'order-svc',
      'archcanvas/order-svc-2.yaml',
      { id: 'order-svc', type: 'compute/service', nodes: [], edges: [] },
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'CANVAS_ALREADY_EXISTS', canvasId: 'order-svc' },
    });
  });

  it('does not register when project is null', () => {
    session.file.setState({ project: null });
    const result = session.file.getState().registerCanvas(
      'order-svc',
      'archcanvas/order-svc.yaml',
      { id: 'order-svc', type: 'compute/service', nodes: [], edges: [] },
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'CANVAS_ALREADY_EXISTS', canvasId: 'order-svc' },
    });
  });
});
