import { describe, it, expect, beforeEach } from 'vitest';
import { screen, act } from '@testing-library/react';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useUiStore } from '@/store/uiStore';
import { RightPanel } from '@/components/layout/RightPanel';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const queueType = (displayName: string) =>
  ({ metadata: { name: 'queue', namespace: 'local', displayName, icon: 'MessageSquare' }, spec: { args: [] } }) as unknown as NodeDef;

/** A registry holding one type, as a rebuild of the registry store leaves it. */
const registryWith = (def: NodeDef) =>
  ({ resolve: (t: string) => (t === 'local/queue' ? def : undefined) }) as unknown as NodeDefRegistry;

beforeEach(() => {
  const root = {
    filePath: 'archcanvas/main.yaml',
    data: { nodes: [{ id: 'q', type: 'local/queue', displayName: 'Orders' }] },
  };
  session.file.setState({
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[root.filePath, root]]), errors: [] } as never,
    dirtyCanvases: new Set(),
  });
  session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
  useUiStore.setState({ rightPanelCollapsed: false, rightPanelMode: 'properties' } as never);
  session.canvas.setState({ selectedNodeIds: new Set(['q']), selectedEdgeKeys: new Set() });
});

describe('RightPanel and the registry', () => {
  it("shows the selected node's type as the registry holds it after a rebuild", () => {
    session.types.setState({ registry: registryWith(queueType('Queue')) });
    renderInSession(<RightPanel />, session);
    expect(screen.getByText('Queue')).toBeTruthy();

    // The NodeDef watcher reloads the project's types: the store holds a new registry.
    act(() => session.types.setState({ registry: registryWith(queueType('Stream')) }));

    expect(screen.getByText('Stream')).toBeTruthy();
    expect(screen.queryByText('Queue')).toBeNull();
  });
});
