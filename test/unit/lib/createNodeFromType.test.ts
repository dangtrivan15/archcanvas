import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock stores before importing the module under test
const mockCanvas = {
  data: {
    nodes: [
      { id: 'node-1', type: 'compute/service', displayName: 'Service' },
      { id: 'node-2', type: 'compute/service', displayName: 'Service 2' },
    ],
  },
};

// The arrow keeps the reference lazy: the mock factory runs before this module's consts exist.
const mockCreate = vi.fn().mockResolvedValue(null);
vi.mock('@/store/frameWrites', () => ({
  createInFrames: (...a: unknown[]) => mockCreate(...a),
}));

import type { Session } from '@/session';
import { createNodeFromType } from '@/lib/createNodeFromType';
import { STACK_TYPE } from '../../helpers/stackTypes';

const mockScreenToFlowPosition = vi.fn().mockReturnValue({ x: 100, y: 200 });

const resolve = (type: string) =>
  type === 'compute/service'
    ? { metadata: { displayName: 'Service', namespace: 'compute', name: 'service' }, spec: {} }
    : type === 'test-stack/server'
      ? STACK_TYPE
      : undefined;

// A minimal session: only what createNodeFromType reads.
function makeSession(withView: boolean): Session {
  const canvasElement = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) };
  return {
    file: { getState: () => ({ getCanvas: () => mockCanvas }) },
    types: { getState: () => ({ resolve }) },
    view: withView
      ? { reactFlow: { screenToFlowPosition: mockScreenToFlowPosition }, canvasElement }
      : { reactFlow: null, canvasElement: null },
  } as unknown as Session;
}

describe('createNodeFromType', () => {
  let session: Session;
  beforeEach(() => {
    vi.clearAllMocks();
    session = makeSession(true);
  });

  it('creates through the frame gate with correct type and unique displayName', async () => {
    await expect(createNodeFromType(session, '__root__', 'compute/service')).resolves.toBeNull();
    // By identity: deep equality would enumerate the session's lazy getters.
    expect(mockCreate.mock.calls[0][0]).toBe(session);
    expect(mockCreate.mock.calls[0].slice(1)).toEqual([
      '__root__',
      [
        expect.objectContaining({
          type: 'compute/service',
          displayName: 'Service 3', // 2 existing → next is 3
        }),
      ],
      [],
    ]);
  });

  it('uses viewport center with offset when no position provided', () => {
    createNodeFromType(session, '__root__', 'compute/service');
    // Should have called screenToFlowPosition with screen center of the canvas
    expect(mockScreenToFlowPosition).toHaveBeenCalledWith({ x: 400, y: 300 });
    const node = mockCreate.mock.calls[0][2][0];
    // Position should be near 100,200 (mocked flow center) ± 30px offset
    expect(node.position.x).toBeGreaterThanOrEqual(100 - 30);
    expect(node.position.x).toBeLessThanOrEqual(100 + 30);
    expect(node.position.y).toBeGreaterThanOrEqual(200 - 30);
    expect(node.position.y).toBeLessThanOrEqual(200 + 30);
  });

  it('uses provided position when given', () => {
    createNodeFromType(session, '__root__', 'compute/service', { x: 500, y: 300 });
    const node = mockCreate.mock.calls[0][2][0];
    expect(node.position).toEqual({ x: 500, y: 300 });
    // Should NOT call screenToFlowPosition when position is explicit
    expect(mockScreenToFlowPosition).not.toHaveBeenCalled();
  });

  it('generates a node id with node- prefix', () => {
    createNodeFromType(session, '__root__', 'compute/service');
    const node = mockCreate.mock.calls[0][2][0];
    expect(node.id).toMatch(/^node-[a-f0-9]{8}$/);
  });

  it('uses type key as fallback displayName when NodeDef not found', () => {
    createNodeFromType(session, '__root__', 'unknown/type');
    const node = mockCreate.mock.calls[0][2][0];
    expect(node.displayName).toBe('type');
  });

  it('falls back to the origin when no canvas is registered', () => {
    createNodeFromType(makeSession(false), '__root__', 'compute/service');
    const node = mockCreate.mock.calls[0][2][0];
    expect(node.position).toEqual({ x: 0, y: 0 });
    expect(mockScreenToFlowPosition).not.toHaveBeenCalled();
  });

  it('falls back to the origin when only the instance is registered', () => {
    const partial = makeSession(true);
    partial.view.canvasElement = null;
    createNodeFromType(partial, '__root__', 'compute/service');
    expect(mockCreate.mock.calls[0][2][0].position).toEqual({ x: 0, y: 0 });
  });

  it('a stack type is created with its default job', () => {
    createNodeFromType(session, '__root__', 'test-stack/server');
    const node = mockCreate.mock.calls[0][2][0];
    expect(node.jobs).toEqual([{ type: 'data/database', name: 'database' }]);
  });

  it('a type without implements is created without jobs', () => {
    createNodeFromType(session, '__root__', 'compute/service');
    const node = mockCreate.mock.calls[0][2][0];
    expect('jobs' in node).toBe(false);
  });
});
