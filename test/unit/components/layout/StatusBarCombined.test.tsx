import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useNavigationStore } from '@/store/navigationStore';
import { StatusBar } from '@/components/layout/StatusBar';

const c = (x: Record<string, unknown>) => x as unknown as Canvas;

const baseRoot = c({
  nodes: [
    { id: 'api', type: 'compute/service' },
    { id: 'db', type: 'data/database' },
  ],
  edges: [{ from: { node: 'api' }, to: { node: 'db' } }],
});

/** An extending project whose own main.yaml adds one node to a base with two nodes and one edge. */
function open(status: 'ready' | 'loading') {
  const root = {
    filePath: '.archcanvas/main.yaml',
    data: c({ nodes: [{ id: 'cache', type: 'data/cache', add: true }] }),
    doc: undefined,
  };
  useFileStore.setState({
    project: {
      root,
      canvases: new Map([[ROOT_CANVAS_KEY, root]]),
      byFile: new Map([[root.filePath, root]]),
      errors: [],
      extends: 'core',
    } as never,
    dirtyCanvases: new Set(),
  });
  useBaseStore.setState({
    status,
    baseName: 'core',
    canvases: status === 'ready' ? new Map([[ROOT_CANVAS_KEY, baseRoot]]) : new Map(),
    version: 1,
  });
  useNavigationStore.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
}

const count = (id: string) => screen.getByTestId(id).getAttribute('data-count');

describe('StatusBar counts on an extending project', () => {
  it('counts the nodes and edges the canvas shows: the base with this project applied', () => {
    open('ready');
    render(<StatusBar />);
    expect(count('node-count')).toBe('3');
    expect(count('edge-count')).toBe('1');
  });

  it('counts a canvas only the base has, which the project has no file for', () => {
    open('ready');
    const sub = c({ nodes: [{ id: 'worker', type: 'compute/service' }] });
    useBaseStore.setState({ canvases: new Map([[ROOT_CANVAS_KEY, baseRoot], ['svc', sub]]), version: 2 });
    useNavigationStore.setState({ currentCanvasId: 'svc' } as never);
    render(<StatusBar />);
    expect(count('node-count')).toBe('1');
    expect(count('edge-count')).toBe('0');
  });

  it("counts the project's own file while the base is not loaded", () => {
    open('loading');
    render(<StatusBar />);
    expect(count('node-count')).toBe('1');
    expect(count('edge-count')).toBe('0');
  });
});
