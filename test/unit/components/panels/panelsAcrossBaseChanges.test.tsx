import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useUiStore } from '@/store/uiStore';
import { RightPanel } from '@/components/layout/RightPanel';
import { EntityPanel } from '@/components/panels/EntityPanel';
import { NotesTab } from '@/components/panels/NotesTab';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const def = { metadata: { displayName: 'Other', icon: 'O' }, spec: { args: [] } } as unknown as NodeDef;

const baseRoot = c({
  nodes: [
    { id: 'a', type: 'compute/service', displayName: 'Service A' },
    { id: 'b', type: 'compute/service' },
  ],
  edges: [{ from: { node: 'a' }, to: { node: 'b' }, protocol: 'gRPC', label: 'dispatch' }],
  entities: [{ name: 'User', description: 'a user', codeRefs: ['src/user.ts'] }],
});

type Status = 'ready' | 'loading' | 'failed';

function open(patch: Record<string, unknown>, status: Status) {
  const root = { filePath: 'archcanvas/main.yaml', data: c(patch) };
  session.file.setState({
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[root.filePath, root]]), errors: [], extends: 'core' } as never,
    dirtyCanvases: new Set(),
  });
  session.base.setState({ status, baseName: 'core', canvases: status === 'ready' ? new Map([[ROOT_CANVAS_KEY, baseRoot]]) : new Map(), version: 1 });
  session.history.getState().clear();
  session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
  useUiStore.setState({ rightPanelCollapsed: false, rightPanelMode: 'properties' } as never);
}

/** The base's status changes the way a (re)load leaves it. */
function setBase(status: Status, root: Canvas = baseRoot) {
  act(() => {
    session.base.setState((s) => ({
      status,
      canvases: status === 'ready' ? new Map([[ROOT_CANVAS_KEY, root]]) : new Map(),
      version: s.version + 1,
    }));
  });
}

const data = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
const label = () => screen.getByPlaceholderText('Optional label') as HTMLInputElement;
const protocol = () => screen.getByPlaceholderText('e.g. HTTP, gRPC, Kafka') as HTMLInputElement;

function focusAndLeave(el: HTMLElement) {
  fireEvent.focus(el);
  fireEvent.blur(el);
}

describe('the edge panel across a change of the base', () => {
  // This project changed only the protocol of the base edge a -> b.
  const patch = { edges: [{ from: { node: 'a' }, to: { node: 'b' }, protocol: 'HTTP' }] };
  const before = JSON.parse(JSON.stringify(patch));

  beforeEach(() => {
    session.canvas.setState({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set(['a→b']) });
  });

  it('opened before the base is ready: leaving the label untouched once it is writes nothing', () => {
    open(patch, 'loading');
    renderInSession(<RightPanel />, session);
    expect(label().value).toBe('');
    setBase('ready');
    expect(label().value).toBe('dispatch');
    focusAndLeave(label());
    focusAndLeave(protocol());
    expect(data()).toEqual(before);
    expect(session.history.getState().undoStack).toHaveLength(0);
  });

  it('opened on the combined view: leaving the label untouched after the base fails writes nothing', () => {
    open(patch, 'ready');
    renderInSession(<RightPanel />, session);
    expect(label().value).toBe('dispatch');
    setBase('failed');
    expect(label().value).toBe('');
    focusAndLeave(label());
    focusAndLeave(protocol());
    expect(data()).toEqual(before);
    expect(session.history.getState().undoStack).toHaveLength(0);
  });

  it('a base reload while ready refreshes the label, and leaving it untouched writes nothing', () => {
    open(patch, 'ready');
    renderInSession(<RightPanel />, session);
    setBase('ready', c({ ...baseRoot, edges: [{ from: { node: 'a' }, to: { node: 'b' }, protocol: 'gRPC', label: 'dispatch v2' }] }));
    expect(label().value).toBe('dispatch v2');
    focusAndLeave(label());
    expect(data()).toEqual(before);
  });

  it('text the user typed survives a base reload and is what gets written', () => {
    open(patch, 'ready');
    renderInSession(<RightPanel />, session);
    fireEvent.change(label(), { target: { value: 'mine' } });
    setBase('ready', c({ ...baseRoot, edges: [{ from: { node: 'a' }, to: { node: 'b' }, protocol: 'gRPC', label: 'dispatch v2' }] }));
    expect(label().value).toBe('mine');
    fireEvent.blur(label());
    expect(data().edges).toEqual([{ from: { node: 'a' }, to: { node: 'b' }, protocol: 'HTTP', label: 'mine' }]);
  });
});

describe('the name of a node whose type this project replaces, across a change of the base', () => {
  beforeEach(() => {
    session.types.setState({ registry: { resolve: (t: string) => (t === 'compute/other' ? def : undefined) } } as never);
    session.canvas.setState({ selectedNodeIds: new Set(['a']), selectedEdgeKeys: new Set() });
  });

  it('opened before the base is ready: editing the name once it is starts from the combined name', () => {
    open({ nodes: [{ id: 'a', type: 'compute/other' }] }, 'loading');
    renderInSession(<RightPanel />, session);
    setBase('ready');
    fireEvent.click(screen.getByText('Service A'));
    const input = screen.getByDisplayValue('Service A');
    fireEvent.blur(input);
    expect(data()).toEqual({ nodes: [{ id: 'a', type: 'compute/other' }] });
    expect(session.history.getState().undoStack).toHaveLength(0);
  });

  it('a name being edited follows a base reload until the user changes it', () => {
    open({ nodes: [{ id: 'a', type: 'compute/other' }] }, 'ready');
    renderInSession(<RightPanel />, session);
    fireEvent.click(screen.getByText('Service A'));
    setBase('ready', c({ ...baseRoot, nodes: [{ id: 'a', type: 'compute/service', displayName: 'Service A2' }, { id: 'b', type: 'compute/service' }] }));
    const input = screen.getByDisplayValue('Service A2');
    fireEvent.blur(input);
    expect(data()).toEqual({ nodes: [{ id: 'a', type: 'compute/other' }] });
  });
});

describe('an entity row across a change of the base', () => {
  it('an edit opened before the base is ready never saves the fallback values over the combined ones', () => {
    open({ entities: [{ name: 'User', description: 'mine' }] }, 'loading');
    renderInSession(<EntityPanel />, session);
    fireEvent.click(screen.getByText('User'));
    fireEvent.click(screen.getByTitle('Edit entity'));
    setBase('ready');
    // The row starts over on the combined entity: the form loaded from this project's entry is gone.
    expect(screen.queryByText('Save')).toBeNull();
    fireEvent.click(screen.getByTitle('Edit entity'));
    expect(screen.getByDisplayValue('src/user.ts')).toBeTruthy();
    fireEvent.click(screen.getByText('Save'));
    expect(data()).toEqual({ entities: [{ name: 'User', description: 'mine' }] });
    expect(session.history.getState().undoStack).toHaveLength(0);
  });

  it('an unchanged edit saved after a base reload writes nothing', () => {
    open({}, 'ready');
    renderInSession(<EntityPanel />, session);
    fireEvent.click(screen.getByText('User'));
    fireEvent.click(screen.getByTitle('Edit entity'));
    setBase('ready', c({ ...baseRoot, entities: [{ name: 'User', description: 'a user', codeRefs: ['src/user.ts', 'src/account.ts'] }] }));
    expect(screen.getByDisplayValue('src/user.ts, src/account.ts')).toBeTruthy();
    fireEvent.click(screen.getByText('Save'));
    expect(data()).toEqual({});
  });
});

describe('a note being edited', () => {
  it('Save without a change writes nothing', () => {
    open({ nodes: [{ id: 'mine', type: 'data/cache', add: true, notes: [{ id: 'n1', author: 'me', content: 'hello' }] }] }, 'loading');
    const notes = [{ id: 'n1', author: 'me', content: 'hello' }];
    renderInSession(<NotesTab notes={notes} canvasId={ROOT_CANVAS_KEY} nodeId="mine" />, session);
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.click(screen.getByText('Save'));
    expect(session.history.getState().undoStack).toHaveLength(0);
  });

  it('a change is written to the note being edited, even after the list above it grew', () => {
    open({ nodes: [{ id: 'mine', type: 'data/cache', add: true, notes: [{ id: 'n1', author: 'me', content: 'hello' }] }] }, 'loading');
    const n1 = { id: 'n1', author: 'me', content: 'hello' };
    const n0 = { id: 'n0', author: 'base', content: 'first' };
    const { rerender } = renderInSession(<NotesTab notes={[n1]} canvasId={ROOT_CANVAS_KEY} nodeId="mine" />, session);
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.change(screen.getByDisplayValue('hello'), { target: { value: 'hello again' } });
    rerender(<NotesTab notes={[n0, n1]} canvasId={ROOT_CANVAS_KEY} nodeId="mine" />);
    fireEvent.click(screen.getByText('Save'));
    const written = (data().nodes![0] as { notes: { id: string; content: string }[] }).notes;
    expect(written.map((n) => [n.id, n.content])).toEqual([['n0', 'first'], ['n1', 'hello again']]);
  });
});
