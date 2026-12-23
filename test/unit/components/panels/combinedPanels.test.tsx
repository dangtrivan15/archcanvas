import { describe, it, expect, beforeEach } from 'vitest';
import { defaultSession } from '@/session/bridge';
import { render, screen, fireEvent } from '@testing-library/react';
import { enablePatches } from 'immer';
import type { Canvas, InlineNode } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useHistoryStore } from '@/store/historyStore';
import { useCanvasStore } from '@/store/canvasStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useRegistryStore } from '@/store/registryStore';
import { useUiStore } from '@/store/uiStore';
import { getCombined } from '@/store/combinedCanvas';
import { RightPanel } from '@/components/layout/RightPanel';
import { NodeDetailPanel } from '@/components/panels/NodeDetailPanel';
import { PropertiesTab } from '@/components/panels/PropertiesTab';
import { EntityPanel } from '@/components/panels/EntityPanel';

enablePatches();

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const def = {
  metadata: { displayName: 'Service', icon: 'S' },
  spec: { args: [{ name: 'port', type: 'number' }, { name: 'host', type: 'string' }] },
} as unknown as NodeDef;

const baseRoot = c({
  nodes: [{ id: 'api', type: 'compute/service', displayName: 'API', args: { port: 80, host: 'h' } }],
  entities: [{ name: 'User', description: 'a user' }],
});

function open(patch: Record<string, unknown>, status: 'ready' | 'loading' = 'ready') {
  const root = { filePath: 'archcanvas/main.yaml', data: c(patch) };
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
  useHistoryStore.getState().clear();
  useNavigationStore.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
  useUiStore.setState({ rightPanelCollapsed: false, rightPanelMode: 'properties' } as never);
}

const patchNodes = () => useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes as unknown as Record<string, unknown>[];
const shown = (id: string) => getCombined(defaultSession(), ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === id) as InlineNode;

describe('panels on a combined canvas', () => {
  beforeEach(() => open({ nodes: [{ id: 'api', description: 'mine' }, { id: 'mine', type: 'data/cache', add: true }] }));

  it("the node panel shows the base node's type and fields in a combined canvas", () => {
    useCanvasStore.getState().selectNodes(['api']);
    render(<RightPanel />);
    expect(screen.queryByTestId('patch-entry-panel')).toBeNull();
    expect(screen.getByText('compute/service')).toBeTruthy();
    expect(screen.getByText('API')).toBeTruthy();
  });

  it('the origin line reads Changed in this project for an enriched node', () => {
    useCanvasStore.getState().selectNodes(['api']);
    render(<RightPanel />);
    expect(screen.getByTestId('origin-line').textContent).toBe('Changed in this project');
  });

  it('the origin line reads From the base and Added in this project', () => {
    open({ nodes: [{ id: 'mine', type: 'data/cache', add: true }] });
    useCanvasStore.getState().selectNodes(['api']);
    const { unmount } = render(<RightPanel />);
    expect(screen.getByTestId('origin-line').textContent).toBe('From the base');
    unmount();
    useCanvasStore.getState().selectNodes(['mine']);
    render(<RightPanel />);
    expect(screen.getByTestId('origin-line').textContent).toBe('Added in this project');
  });

  it("PatchEntryPanel shows only while the base isn't ready", () => {
    open({ nodes: [{ id: 'api', description: 'mine' }] }, 'loading');
    useCanvasStore.getState().selectNodes(['api']);
    render(<RightPanel />);
    expect(screen.getByTestId('patch-entry-panel')).toBeTruthy();
  });

  it('setting one arg on a replaced-type base node writes only that key', () => {
    open({ nodes: [{ id: 'api', type: 'compute/other' }] });
    useRegistryStore.setState({ registry: { resolve: (t: string) => (t === 'compute/other' ? def : undefined) } } as never);
    useCanvasStore.getState().selectNodes(['api']);
    render(<RightPanel />);
    // The base's args (port, host) are still shown on the replaced node.
    expect(screen.getByDisplayValue('80')).toBeTruthy();
    const host = screen.getByDisplayValue('h');
    fireEvent.change(host, { target: { value: 'new-host' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(host).toHaveProperty('value', 'new-host');
    expect(patchNodes()).toEqual([{ id: 'api', type: 'compute/other', args: { host: 'new-host' } }]);
  });

  it('blurring the name field without a change writes nothing', () => {
    open({});
    render(<NodeDetailPanel node={shown('api')} nodeDef={def} canvasId={ROOT_CANVAS_KEY} origin="base" />);
    fireEvent.click(screen.getByText('API'));
    const input = screen.getByDisplayValue('API');
    fireEvent.blur(input);
    expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toEqual({});
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('blurring the name of a node that has none writes no displayName', () => {
    open({ nodes: [{ id: 'mine', type: 'data/cache', add: true }] });
    render(<NodeDetailPanel node={shown('mine')} nodeDef={def} canvasId={ROOT_CANVAS_KEY} origin="added" />);
    fireEvent.click(screen.getByText('mine'));
    fireEvent.blur(screen.getByDisplayValue('mine'));
    expect(patchNodes()).toEqual([{ id: 'mine', type: 'data/cache', add: true }]);
  });

  it('a refused arg removal shows why and writes nothing', () => {
    open({});
    // The base sets port and host; args that lack `host` would remove it, which a patch cannot say.
    const node = { ...shown('api'), args: { port: 80 } } as InlineNode;
    render(<PropertiesTab node={node} nodeDef={def} canvasId={ROOT_CANVAS_KEY} />);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '81' } });
    expect(screen.getByRole('alert').textContent).toContain('host');
    expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toEqual({});
  });

  it('entity edit sends only the changed field', () => {
    open({});
    render(<EntityPanel />);
    fireEvent.click(screen.getByText('User'));
    fireEvent.click(screen.getByTitle('Edit entity'));
    fireEvent.click(screen.getByText('Save'));
    expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toEqual({});
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('an unchanged Save of an entity whose description has surrounding whitespace writes nothing', () => {
    useBaseStore.setState({ canvases: new Map([[ROOT_CANVAS_KEY, c({ entities: [{ name: 'User', description: '  a user ' }] })]]) });
    open({});
    useBaseStore.setState({ canvases: new Map([[ROOT_CANVAS_KEY, c({ entities: [{ name: 'User', description: '  a user ' }] })]]), version: 2 });
    render(<EntityPanel />);
    fireEvent.click(screen.getByText('User'));
    fireEvent.click(screen.getByTitle('Edit entity'));
    fireEvent.click(screen.getByText('Save'));
    expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toEqual({});
  });

  it('the entity panel lists the combined entities with their origin', () => {
    open({ entities: [{ name: 'Order', add: true }] });
    render(<EntityPanel />);
    expect(screen.getByText('User')).toBeTruthy();
    expect(screen.getByText('Order')).toBeTruthy();
    expect(screen.getAllByTestId('origin-line').map((e) => e.textContent)).toEqual(['From the base', 'Added in this project']);
  });
});
