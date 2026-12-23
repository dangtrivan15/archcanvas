import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import type { Edge, InlineNode } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import { ROOT_CANVAS_KEY, type ResolvedProject } from '@/storage/fileResolver';
import { useUiStore } from '@/store/uiStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource, memorySource } from '@/platform/projectSource';
import { NodeDetailPanel } from '@/components/panels/NodeDetailPanel';
import { EdgeDetailPanel } from '@/components/panels/EdgeDetailPanel';
import { EntityPanel } from '@/components/panels/EntityPanel';
import { ReadOnlyValue } from '@/components/panels/ReadOnlyValue';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const nodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: { name: 'db', namespace: 'test', version: '1.0.0', displayName: 'Database', description: 'd', icon: 'x' },
  spec: {
    args: [
      { name: 'engine', type: 'string', required: true, description: 'Which engine' },
      { name: 'replicas', type: 'number' },
      { name: 'mode', type: 'enum', options: ['primary', 'replica'] },
      { name: 'encrypted', type: 'boolean' },
      { name: 'ttl', type: 'duration' },
    ],
    ports: [],
  },
} as unknown as NodeDef;

const node = {
  id: 'db1',
  type: 'test/db',
  displayName: 'Orders DB',
  color: '#ef4444',
  args: { engine: 'postgres', replicas: 3, mode: 'replica', encrypted: true, ttl: '30s' },
  notes: [{ id: 'n1', author: 'ada', content: 'See https://example.com/doc now', tags: ['todo'], createdAt: '2026-01-01T00:00:00Z' }],
  codeRefs: ['src/db/orders.ts'],
} as unknown as InlineNode;

const edge = {
  from: { node: 'api' },
  to: { node: 'db1' },
  label: 'reads orders',
  protocol: 'gRPC',
  callback: true,
  entities: ['Order'],
  notes: [{ id: 'e1', author: 'bo', content: 'edge note body', createdAt: '2026-01-01T00:00:00Z' }],
} as unknown as Edge;

const project = {
  root: { data: { nodes: [], edges: [edge], entities: [{ name: 'Order', description: 'A purchase order', codeRefs: ['src/order.ts'] }] } },
  canvases: new Map([
    [ROOT_CANVAS_KEY, { data: { nodes: [], edges: [edge], entities: [{ name: 'Order', description: 'A purchase order', codeRefs: ['src/order.ts'] }] } }],
  ]),
} as unknown as ResolvedProject;

// The entity filter only narrows what is shown, so it stays in view-only.
const CONTROLS = 'input:not([data-role="entity-filter"]), textarea, select, [role="checkbox"], [role="combobox"], input[type="color"]';

/** No button that reads as an edit: delete, remove, add, edit, rename or a "+" add. */
function expectNoEditButtons(root: HTMLElement) {
  const names = Array.from(root.querySelectorAll('button')).map(
    (b) => `${b.textContent ?? ''} ${b.getAttribute('title') ?? ''} ${b.getAttribute('aria-label') ?? ''}`.trim(),
  );
  for (const n of names) expect(n).not.toMatch(/delete|remove|add|edit|rename|^\+/i);
}

function setSource(viewOnly: boolean) {
  const fs = new InMemoryFileSystem();
  session.file.setState({
    project,
    source: viewOnly ? snapshotSource(fs, 'p', 'd') : memorySource(fs, 'p'),
  } as never);
  session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
}

const tab = (name: string) => {
  useUiStore.getState().setDetailPanelTab(name as never);
};

const renderNode = (t: 'properties' | 'notes' | 'codeRefs') => {
  if (t !== 'properties') tab(t);
  return renderInSession(<NodeDetailPanel node={node} nodeDef={nodeDef} canvasId={ROOT_CANVAS_KEY} />, session);
};

beforeEach(() => {
  cleanup();
  useUiStore.getState().setDetailPanelTab(null as never);
});

describe('view-only panels', () => {
  beforeEach(() => setSource(true));

  it('shows a node as text only', () => {
    const { container } = renderNode('properties');
    expect(container.querySelectorAll(CONTROLS)).toHaveLength(0);
    expect(container.querySelector('button[aria-label="Change node color"]')).toBeNull();
    const swatch = screen.getByRole('img', { name: 'Node color #ef4444' });
    expect(swatch.tagName).not.toBe('BUTTON');
    expect(getComputedStyle(swatch).backgroundColor).toMatch(/239,\s*68,\s*68|#ef4444/i);
    expectNoEditButtons(container);
    for (const t of ['Orders DB', 'postgres', '3', 'replica', 'Yes', '30s', 'Which engine']) {
      expect(screen.getAllByText(t).length).toBeGreaterThan(0);
    }
    // The name is not an edit affordance.
    fireEvent.click(screen.getByText('Orders DB'));
    expect(container.querySelectorAll(CONTROLS)).toHaveLength(0);
  });

  it('shows the notes tab as text only', () => {
    const { container } = renderNode('notes');
    expect(container.querySelectorAll(CONTROLS)).toHaveLength(0);
    expectNoEditButtons(container);
    expect(screen.queryByText('+ Add Note')).toBeNull();
    expect(screen.queryByText('Edit')).toBeNull();
    expect(screen.queryByText('Delete')).toBeNull();
    expect(screen.getByText('ada')).toBeTruthy();
    expect(screen.getByText(/See https:\/\/example.com\/doc now/)).toBeTruthy();
    expect(screen.getByText('todo')).toBeTruthy();
  });

  it('shows the code tab as text only', () => {
    const { container } = renderNode('codeRefs');
    expect(container.querySelectorAll(CONTROLS)).toHaveLength(0);
    expectNoEditButtons(container);
    expect(screen.queryByText('+ Add Code Ref')).toBeNull();
    expect(screen.queryByTitle('Remove')).toBeNull();
    expect(screen.getByText('src/db/orders.ts')).toBeTruthy();
  });

  it('shows an edge as text only', () => {
    const { container } = renderInSession(<EdgeDetailPanel edge={edge} canvasId={ROOT_CANVAS_KEY} />, session);
    expect(container.querySelectorAll(CONTROLS)).toHaveLength(0);
    expectNoEditButtons(container);
    expect(screen.queryByText('+ Add Entity')).toBeNull();
    expect(screen.queryByTitle('Remove entity')).toBeNull();
    expect(screen.queryByText('+ Add Note')).toBeNull();
    for (const t of ['reads orders', 'Order', 'edge note body']) expect(screen.getAllByText(t).length).toBeGreaterThan(0);
    expect(screen.getAllByText('gRPC').length).toBeGreaterThan(0);
    expect(screen.getByText(/Callback.*Yes/)).toBeTruthy();
  });

  it('shows an entity as text only', () => {
    const { container } = renderInSession(<EntityPanel />, session);
    fireEvent.click(screen.getByText('Order'));
    expect(container.querySelectorAll(CONTROLS)).toHaveLength(0);
    expectNoEditButtons(container);
    // Filtering is reading, not editing: it stays and narrows the list.
    const filter = container.querySelector('[data-role="entity-filter"]') as HTMLInputElement;
    expect(filter).not.toBeNull();
    fireEvent.change(filter, { target: { value: 'zzz' } });
    expect(screen.getByText('No entities in this scope')).toBeTruthy();
    fireEvent.change(filter, { target: { value: 'ord' } });
    expect(screen.getAllByText('Order').length).toBeGreaterThan(0);
    expect(screen.queryByText('+ New Entity')).toBeNull();
    expect(screen.queryByTitle('Edit entity')).toBeNull();
    expect(screen.queryByTitle('Delete entity')).toBeNull();
    expect(screen.getAllByText('A purchase order').length).toBeGreaterThan(0);
    expect(screen.getByText('src/order.ts')).toBeTruthy();
  });
});

describe('writable panels', () => {
  beforeEach(() => setSource(false));

  it('keeps the node controls', () => {
    const { container } = renderNode('properties');
    expect(container.querySelectorAll('input[type="text"]').length).toBe(2);
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(1);
    expect(container.querySelectorAll('select')).toHaveLength(1);
    expect(container.querySelectorAll('[role="checkbox"]')).toHaveLength(1);
    expect(container.querySelector('button[aria-label="Change node color"]')).not.toBeNull();
  });

  it('keeps the notes and code controls', () => {
    renderNode('notes');
    expect(screen.getByText('+ Add Note')).toBeTruthy();
    cleanup();
    renderNode('codeRefs');
    expect(screen.getByText('+ Add Code Ref')).toBeTruthy();
    expect(screen.getByTitle('Remove')).toBeTruthy();
  });

  it('keeps the edge controls', () => {
    const { container } = renderInSession(<EdgeDetailPanel edge={edge} canvasId={ROOT_CANVAS_KEY} />, session);
    expect(container.querySelectorAll('input[type="text"], input:not([type])')).toHaveLength(2);
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(screen.getByText('+ Add Entity')).toBeTruthy();
    expect(screen.getByTitle('Remove entity')).toBeTruthy();
  });

  it('keeps the entity controls', () => {
    renderInSession(<EntityPanel />, session);
    fireEvent.click(screen.getByText('Order'));
    expect(screen.getByText('+ New Entity')).toBeTruthy();
    expect(screen.getByTitle('Edit entity')).toBeTruthy();
    expect(screen.getByPlaceholderText('Filter entities...')).toBeTruthy();
  });
});

describe('ReadOnlyValue', () => {
  it('renders each kind of value and the empty wording', () => {
    const { rerender } = renderInSession(<ReadOnlyValue value="x" />, session);
    expect(screen.getByText('x')).toBeTruthy();
    rerender(<ReadOnlyValue value={false} />);
    expect(screen.getByText('No')).toBeTruthy();
    rerender(<ReadOnlyValue value={['a', 'b']} />);
    expect(screen.getByText('a, b')).toBeTruthy();
    rerender(<ReadOnlyValue value={undefined} empty="Nothing here" />);
    expect(screen.getByText('Nothing here')).toBeTruthy();
    rerender(<ReadOnlyValue value={'l1\nl2'} multiline />);
    const long = screen.getByText(/l1/);
    expect(long.textContent).toBe('l1\nl2');
    expect(getComputedStyle(long).whiteSpace).toBe('pre-wrap');
  });
});
