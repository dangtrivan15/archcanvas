import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useFileStore } from '@/store/fileStore';
import { useCanvasStore } from '@/store/canvasStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useRegistryStore } from '@/store/registryStore';
import { useUiStore } from '@/store/uiStore';
import { RightPanel } from '@/components/layout/RightPanel';

const queueType = (displayName: string) =>
  ({ metadata: { name: 'queue', namespace: 'local', displayName, icon: 'MessageSquare' }, spec: { args: [] } }) as unknown as NodeDef;

/** A registry holding one type, as a rebuild of the registry store leaves it. */
const registryWith = (def: NodeDef) =>
  ({ resolve: (t: string) => (t === 'local/queue' ? def : undefined) }) as unknown as NodeDefRegistry;

beforeEach(() => {
  const root = {
    filePath: '.archcanvas/main.yaml',
    data: { nodes: [{ id: 'q', type: 'local/queue', displayName: 'Orders' }] },
  };
  useFileStore.setState({
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[root.filePath, root]]), errors: [] } as never,
    dirtyCanvases: new Set(),
  });
  useNavigationStore.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
  useUiStore.setState({ rightPanelCollapsed: false, rightPanelMode: 'properties' } as never);
  useCanvasStore.setState({ selectedNodeIds: new Set(['q']), selectedEdgeKeys: new Set() });
});

describe('RightPanel and the registry', () => {
  it("shows the selected node's type as the registry holds it after a rebuild", () => {
    useRegistryStore.setState({ registry: registryWith(queueType('Queue')) });
    render(<RightPanel />);
    expect(screen.getByText('Queue')).toBeTruthy();

    // The NodeDef watcher reloads the project's types: the store holds a new registry.
    act(() => useRegistryStore.setState({ registry: registryWith(queueType('Stream')) }));

    expect(screen.getByText('Stream')).toBeTruthy();
    expect(screen.queryByText('Queue')).toBeNull();
  });
});
