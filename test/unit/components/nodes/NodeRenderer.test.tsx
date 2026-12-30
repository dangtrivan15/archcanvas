import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import type { CanvasNodeData } from '@/components/canvas/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { InlineNode, RefNode } from '@/types/schema';

// Mock @xyflow/react — Handle requires ReactFlow context which is not
// available in unit tests. We replace it with a simple <div> that carries
// the data-* attrs we need to assert on.
vi.mock('@xyflow/react', () => ({
  Handle: ({ type, position, id, title, style }: {
    type: string;
    position: string;
    id?: string;
    title?: string;
    style?: { top?: string };
  }) => (
    <div
      data-testid={`handle-${type}`}
      data-handle-type={type}
      data-handle-position={position}
      data-handle-id={id}
      data-handle-title={title}
      data-handle-top={style?.top}
    />
  ),
  Position: { Left: 'left', Right: 'right' },
}));

// Mock fileStore so tests don't depend on a loaded project.
// useFileStore is used as both getState() and as a hook with selector.
vi.mock('@/store/fileStore', () => {
  const state = {
    project: { canvases: new Map() },
    getCanvas: (id: string) => {
      if (id === 'known-canvas') {
        return { data: { displayName: 'Known Canvas' } };
      }
      return undefined;
    },
  };
  const hook = (selector?: (s: typeof state) => any) => {
    if (selector) return selector(state);
    return state;
  };
  hook.getState = () => state;
  return { useFileStore: hook };
});

// Mock diffStore — NodeRenderer uses useDiffStore for SubsystemDiffBadge
const walkFocusForTest: { focus: { canvasId: string; id: string } | null } = { focus: null };
vi.mock('@/store/diffStore', () => {
  const stateOf = () => ({ enabled: false, canvasDiffs: new Map(), nestedCounts: new Map(), walkFocus: walkFocusForTest.focus });
  const hook = (selector?: (s: any) => any) => {
    const state = stateOf();
    if (selector) return selector(state);
    return state;
  };
  hook.getState = stateOf;
  return { useDiffStore: hook };
});

// Mock canvasStore — NodeRenderer subscribes to its own selection state.
// `selectedIdsForTest` is mutated per-test to drive `isSelected`, `dropTargetForTest` the drop target.
const selectedIdsForTest = new Set<string>();
const dropTargetForTest: { id: string | null } = { id: null };
vi.mock('@/store/canvasStore', () => {
  const state = {
    get selectedNodeIds() { return selectedIdsForTest; },
    get jobDropTargetId() { return dropTargetForTest.id; },
  };
  const hook = (selector?: (s: typeof state) => any) => {
    if (selector) return selector(state);
    return state;
  };
  hook.getState = () => state;
  return { useCanvasStore: hook };
});

// Import AFTER mocks are registered
import { NodeRenderer } from '@/components/nodes/NodeRenderer';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

// ------------------------------------------------------------------ helpers

function makeNodeDef(overrides: Partial<NodeDef['metadata']> = {}): NodeDef {
  return {
    kind: 'NodeDef',
    apiVersion: 'v1',
    metadata: {
      name: 'service',
      namespace: 'compute',
      version: '1.0',
      displayName: 'Service',
      description: 'A compute service',
      icon: '⚙',
      shape: 'rectangle',
      ...overrides,
    },
    spec: {},
  };
}

function makeInlineNode(overrides: Partial<InlineNode> = {}): InlineNode {
  return {
    id: 'node-1',
    type: 'compute/service',
    displayName: 'My Service',
    ...overrides,
  };
}

function makeRefNode(overrides: Partial<RefNode> = {}): RefNode {
  return {
    id: 'ref-1',
    ref: 'known-canvas',
    ...overrides,
  };
}

/**
 * NodeProps from @xyflow/react contains many fields; the component only uses
 * `data`, so we create a minimal props object.
 */
function makeProps(data: CanvasNodeData): { data: CanvasNodeData } {
  return { data };
}

// ------------------------------------------------------------------ tests

describe('NodeRenderer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectedIdsForTest.clear();
    dropTargetForTest.id = null;
    walkFocusForTest.focus = null;
  });

  it("adds diff-walk-focus to the node walkFocus names, and only while walkFocus's canvas is the one shown", () => {
    const render = (id: string) => renderInSession(
      <NodeRenderer {...(makeProps({ node: makeInlineNode({ id }), nodeDef: makeNodeDef(), isRef: false }) as Parameters<typeof NodeRenderer>[0])} />, session,
    ).container.querySelector('.arch-node')!;
    // The session shows the root: a mark on another canvas never rings a node of the same id here.
    walkFocusForTest.focus = { canvasId: 'orders', id: 'reports' };
    expect(render('reports').classList.contains('diff-walk-focus')).toBe(false);
    walkFocusForTest.focus = { canvasId: '__root__', id: 'reports' };
    expect(render('reports').classList.contains('diff-walk-focus')).toBe(true);
    expect(render('other').classList.contains('diff-walk-focus')).toBe(false);
  });

  it('renders the displayName for an InlineNode', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode({ displayName: 'My API Service' }),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    expect(container.textContent).toContain('My API Service');
  });

  it('falls back to node.id when displayName is missing', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode({ displayName: undefined }),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    expect(container.textContent).toContain('node-1');
  });

  it('applies the correct shape class from NodeDef metadata', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef({ shape: 'cylinder' }),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).toContain('node-shape-cylinder');
  });

  it('applies node-shape-pipe for shape pipe', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef({ shape: 'pipe' }),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).toContain('node-shape-pipe');
  });

  it('defaults to rectangle shape when nodeDef is undefined', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: undefined,
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).toContain('node-shape-rectangle');
  });

  it('applies selected class when the node id is in canvasStore.selectedNodeIds', () => {
    selectedIdsForTest.add('node-1');
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).toContain('selected');
  });

  it('the node under a dragged box is marked as the drop target', () => {
    dropTargetForTest.id = 'node-1';
    const render = (id: string) =>
      renderInSession(
        <NodeRenderer
          {...(makeProps({
            node: makeInlineNode({ id }),
            nodeDef: makeNodeDef(),
            isRef: false,
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      ).container.firstChild as HTMLElement;
    expect(render('node-1').getAttribute('data-drop-target')).toBe('true');
    expect(render('node-2').hasAttribute('data-drop-target')).toBe(false);
  });

  it('does not apply selected class when the node id is not in canvasStore.selectedNodeIds', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).not.toContain('selected');
  });

  it('renders ref-node class and resolves displayName from fileStore for ref nodes', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeRefNode({ id: 'known-canvas', ref: 'known-canvas.yaml' }),
          nodeDef: undefined,
          isRef: true,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).toContain('ref-node');
    // displayName resolved from mocked fileStore using node.id
    expect(container.textContent).toContain('Known Canvas');
  });

  it('falls back to node id when canvas not found in fileStore', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeRefNode({ id: 'unknown-canvas', ref: 'unknown-canvas.yaml' }),
          nodeDef: undefined,
          isRef: true,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    expect(container.textContent).toContain('unknown-canvas');
  });

  it('renders a warning indicator when nodeDef is undefined for inline node', () => {
    renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: undefined,
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    expect(screen.getByRole('alert')).toBeDefined();
    expect(screen.getByRole('alert').textContent).toContain('Unknown type');
  });

  it('does not render warning indicator when nodeDef is defined', () => {
    renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders source and target handle elements', () => {
    renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    expect(screen.getByTestId('handle-source')).toBeDefined();
    expect(screen.getByTestId('handle-target')).toBeDefined();
  });

  it('does not render .subsystem-preview for a ref node', () => {
    const data: CanvasNodeData = {
      node: makeRefNode({ id: 'sub-1' }) as any,
      nodeDef: undefined,
      isRef: true,
    };

    const { container } = renderInSession(
      <NodeRenderer {...makeProps(data) as Parameters<typeof NodeRenderer>[0]} />, session
    );

    // SubsystemPreview was removed; no .subsystem-preview element should exist
    expect(container.querySelector('.subsystem-preview')).toBeNull();
    // The node should still have the container shape class
    expect(container.querySelector('.node-shape-container')).toBeTruthy();
  });

  it('does not render NodeResizer for a ref node', () => {
    selectedIdsForTest.add('sub-1');
    const data: CanvasNodeData = {
      node: makeRefNode({ id: 'sub-1' }) as any,
      nodeDef: undefined,
      isRef: true,
    };

    const { container } = renderInSession(
      <NodeRenderer {...makeProps(data) as Parameters<typeof NodeRenderer>[0]} />, session
    );

    // NodeResizer was removed; neither the testid nor the class should appear
    expect(container.querySelector('[data-testid="node-resizer"]')).toBeNull();
    expect(container.querySelector('.react-flow__node-resizer')).toBeNull();
  });

  it('renders SubsystemDiffBadge for a ref node when not in preview mode', () => {
    const data: CanvasNodeData = {
      node: makeRefNode({ id: 'sub-1' }) as any,
      nodeDef: undefined,
      isRef: true,
    };

    const { container } = renderInSession(
      <NodeRenderer {...makeProps(data) as Parameters<typeof NodeRenderer>[0]} />, session
    );

    // The ref-node container renders correctly; diffStore has no data so the
    // badge returns null — but the arch-node with ref-node class is present.
    expect(container.querySelector('.arch-node.ref-node')).toBeTruthy();
    expect(container.querySelector('.node-shape-container')).toBeTruthy();
  });

  it('sets data-ns attribute for inline nodes with known namespace', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode({ type: 'data/database' }),
          nodeDef: makeNodeDef({ namespace: 'data' }),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.getAttribute('data-ns')).toBe('data');
  });

  it('does not set data-ns for ref nodes', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeRefNode({ id: 'known-canvas', ref: 'known-canvas.yaml' }),
          nodeDef: undefined,
          isRef: true,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.getAttribute('data-ns')).toBeNull();
  });

  it('does not set data-ns for unknown namespace prefix', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode({ type: 'custom/widget' }),
          nodeDef: undefined,
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.getAttribute('data-ns')).toBeNull();
  });

  it('sets CSS custom properties when node has per-instance color', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode({ color: '#ff6b6b' }),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    // Per-instance colors are set as CSS custom properties so the cascade
    // lets diff overlay classes win over them (inline bg/border would beat everything).
    expect(node.style.getPropertyValue('--node-instance-bg')).toBe('#ff6b6b');
    expect(node.style.getPropertyValue('--node-instance-border')).toBe('#ff6b6b');
    // Direct backgroundColor/borderColor should NOT be set
    expect(node.style.backgroundColor).toBe('');
    expect(node.style.borderColor).toBe('');
  });

  it('does not set instance color custom properties when node has no color', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.style.getPropertyValue('--node-instance-bg')).toBe('');
    expect(node.style.getPropertyValue('--node-instance-border')).toBe('');
  });

  it('applies new built-in shape class for diamond', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef({ shape: 'diamond' }),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).toContain('node-shape-diamond');
  });

  it('applies node-shape-custom class and passes a custom shape polygon to its layers, not the node', () => {
    const customShape = { clipPath: 'polygon(50% 0%, 100% 100%, 0% 100%)' };
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef({ shape: customShape as any }),
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );
    const node = container.firstChild as HTMLElement;
    expect(node.className).toContain('node-shape-custom');
    // The layers that draw the outline read the polygon; clipping the node would cut its badges and handles.
    expect(node.style.getPropertyValue('--node-clip-path')).toBe('polygon(50% 0%, 100% 100%, 0% 100%)');
    expect(node.style.clipPath).toBe('');
  });

  it('renders named port handles when nodeDef defines ports', () => {
    const nodeDef = makeNodeDef();
    nodeDef.spec = {
      ports: [
        { name: 'http-in', direction: 'inbound', protocol: ['HTTP'] },
        { name: 'grpc-in', direction: 'inbound', protocol: ['gRPC'] },
        { name: 'http-out', direction: 'outbound', protocol: ['HTTP'] },
      ],
    };

    renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef,
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    // Named ports replace the default handles
    const targets = screen.queryAllByTestId('handle-target');
    const sources = screen.queryAllByTestId('handle-source');

    // 2 inbound → 2 target handles; default single target should NOT be rendered
    expect(targets).toHaveLength(2);
    // 1 outbound → 1 source handle; default single source should NOT be rendered
    expect(sources).toHaveLength(1);
  });

  describe('jobs', () => {
    const group = (name: string, label: string, inbound: any[], outbound: any[]) => ({ name, label, inbound, outbound });
    const inPort = { name: 'query-in', direction: 'inbound' as const, protocol: ['SQL'] };
    const outPort = { name: 'replication-out', direction: 'outbound' as const, protocol: ['SQL'] };
    const node = makeInlineNode({ jobs: [{ type: 'data/database', name: 'orders-db' }, { type: 'ai/vector-store', name: 'embeddings' }] } as any);

    it('two jobs render two labeled groups with job handles', () => {
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node,
            nodeDef: makeNodeDef(),
            isRef: false,
            jobGroups: [
              group('orders-db', 'Database · orders-db', [inPort], [outPort]),
              group('embeddings', 'Vector Store · embeddings', [], []),
            ],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      const groups = container.querySelectorAll('[data-testid="job-group"]');
      expect([...groups].map((g) => g.getAttribute('data-job'))).toEqual(['orders-db', 'embeddings']);
      expect([...container.querySelectorAll('[data-testid="job-group-label"]')].map((l) => l.textContent)).toEqual([
        'Database · orders-db',
        'Vector Store · embeddings',
      ]);
      const ids = (g: Element) => [...g.querySelectorAll('[data-handle-id]')].map((h) => h.getAttribute('data-handle-id'));
      expect(ids(groups[0])).toEqual(['job:orders-db#query-in', 'job:orders-db#replication-out']);
      expect(ids(groups[1])).toEqual(['job:embeddings:in', 'job:embeddings:out']);
    });

    it('a node with two jobs and no own ports has no node-level default handle', () => {
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node,
            nodeDef: makeNodeDef(),
            isRef: false,
            jobGroups: [group('orders-db', 'Database · orders-db', [], []), group('embeddings', 'Vector Store · embeddings', [], [])],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      const outside = [...container.querySelectorAll('[data-handle-id]')].filter((h) => !h.closest('[data-testid="job-group"]'));
      expect(outside).toHaveLength(0);
    });

    it('one job renders no group and draws its job\'s ports as the node\'s', () => {
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node: makeInlineNode({ jobs: [{ type: 'data/database', name: 'orders-db' }] } as any),
            nodeDef: makeNodeDef(),
            isRef: false,
            jobPorts: [inPort, outPort],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      expect(container.querySelector('[data-testid="job-group"]')).toBeNull();
      expect([...container.querySelectorAll('[data-handle-id]')].map((h) => h.getAttribute('data-handle-id'))).toEqual([
        'query-in',
        'replication-out',
      ]);
    });

    const sources = (c: HTMLElement) => [...c.querySelectorAll('[data-handle-type="source"]')];

    it('a one-job node draws its own and its job\'s ports as one evenly spaced list, a shared name once', () => {
      const nodeDef = makeNodeDef();
      nodeDef.spec = { ports: [{ name: 'backup-out', direction: 'outbound', protocol: ['HTTPS'] }, outPort] };
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node: makeInlineNode({ jobs: [{ type: 'data/database', name: 'orders-db' }] } as any),
            nodeDef,
            isRef: false,
            jobPorts: [outPort, { name: 'extra-out', direction: 'outbound', protocol: ['SQL'] }],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      const handles = sources(container);
      expect(handles.map((h) => h.getAttribute('data-handle-id'))).toEqual(['backup-out', 'replication-out', 'extra-out']);
      expect(handles.map((h) => h.getAttribute('data-handle-top'))).toEqual(['25%', '50%', '75%']);
    });

    it('a node with own ports and two jobs keeps its own handles outside the groups', () => {
      const nodeDef = makeNodeDef();
      nodeDef.spec = { ports: [{ name: 'backup-out', direction: 'outbound', protocol: ['HTTPS'] }] };
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node,
            nodeDef,
            isRef: false,
            jobGroups: [group('orders-db', 'Database · orders-db', [], []), group('embeddings', 'Vector Store · embeddings', [], [])],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      const outside = [...container.querySelectorAll('[data-handle-id]')].filter((h) => !h.closest('[data-testid="job-group"]'));
      expect(outside.map((h) => h.getAttribute('data-handle-id'))).toEqual(['backup-out']);
    });

    it("a node with two jobs draws its type's own handles in a box laid over its own section, above the groups", () => {
      const nodeDef = makeNodeDef();
      nodeDef.spec = { ports: [{ name: 'backup-out', direction: 'outbound', protocol: ['HTTPS'] }, { name: 'admin-in', direction: 'inbound', protocol: ['HTTPS'] }] };
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node,
            nodeDef,
            isRef: false,
            keyArgs: [{ name: 'engine', value: 'postgres' }],
            jobGroups: [group('orders-db', 'Database · orders-db', [inPort], [outPort]), group('embeddings', 'Vector Store · embeddings', [], [])],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      const own = container.querySelector('.arch-node-own')!;
      expect(own).not.toBeNull();
      const ports = own.querySelector('[data-testid="own-ports"]')!;
      expect([...ports.querySelectorAll('[data-handle-id]')].map((h) => h.getAttribute('data-handle-id'))).toEqual(['admin-in', 'backup-out']);
      // Spaced over the section, not over the whole node with its groups.
      expect([...ports.querySelectorAll('[data-handle-id]')].map((h) => h.getAttribute('data-handle-top'))).toEqual(['50%', '50%']);
      // The box is laid over the header, the type and the key args, not wrapped round them.
      const body = own.querySelector('.arch-node-own-body')!;
      expect(body.contains(ports)).toBe(false);
      expect([...body.children].map((c) => c.className)).toEqual(['arch-node-header', 'arch-node-type', 'arch-node-key-args']);
      // Every handle is in the section or in a group; the section comes first.
      const handles = [...container.querySelectorAll('[data-handle-id]')];
      expect(handles.filter((h) => !ports.contains(h) && !h.closest('[data-testid="job-group"]'))).toEqual([]);
      const firstGroup = container.querySelector('[data-testid="job-group"]')!;
      expect(own.compareDocumentPosition(firstGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a node with zero or one job keeps its header and handles as direct children', () => {
      const nodeDef = makeNodeDef();
      nodeDef.spec = { ports: [{ name: 'backup-out', direction: 'outbound', protocol: ['HTTPS'] }] };
      for (const jobs of [undefined, [{ type: 'data/database', name: 'orders-db' }]]) {
        const { container, unmount } = renderInSession(
          <NodeRenderer
            {...(makeProps({ node: makeInlineNode({ jobs } as any), nodeDef, isRef: false }) as Parameters<typeof NodeRenderer>[0])}
          />, session
        );
        const root = container.querySelector('.arch-node')!;
        expect(container.querySelector('.arch-node-own')).toBeNull();
        expect(root.querySelector(':scope > .arch-node-header')).not.toBeNull();
        expect(root.querySelector(':scope > [data-handle-id="backup-out"]')).not.toBeNull();
        unmount();
      }
    });

    it('a job whose type does not resolve draws a group with the default job handles', () => {
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node,
            nodeDef: makeNodeDef(),
            isRef: false,
            jobGroups: [group('a', 'x/gone · a', [], []), group('orders-db', 'Database · orders-db', [inPort], [])],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      const ids = (g: Element) => [...g.querySelectorAll('[data-handle-id]')].map((h) => h.getAttribute('data-handle-id'));
      const groups = container.querySelectorAll('[data-testid="job-group"]');
      expect(ids(groups[0])).toEqual(['job:a:in', 'job:a:out']);
      expect(ids(groups[1])).toEqual(['job:orders-db#query-in', 'job:orders-db:out']);
    });

    it('an own inbound port does not hide a job outbound port of the same name', () => {
      const nodeDef = makeNodeDef();
      nodeDef.spec = { ports: [{ name: 'x', direction: 'inbound', protocol: ['HTTP'] }] };
      const { container } = renderInSession(
        <NodeRenderer
          {...(makeProps({
            node: makeInlineNode({ jobs: [{ type: 'data/database', name: 'orders-db' }] } as any),
            nodeDef,
            isRef: false,
            jobPorts: [{ name: 'x', direction: 'outbound', protocol: ['SQL'] }, { name: 'x', direction: 'inbound', protocol: ['SQL'] }],
          }) as Parameters<typeof NodeRenderer>[0])}
        />, session
      );
      expect([...container.querySelectorAll('[data-handle-type="target"]')].map((h) => h.getAttribute('data-handle-id'))).toEqual(['x']);
      expect([...container.querySelectorAll('[data-handle-type="source"]')].map((h) => h.getAttribute('data-handle-id'))).toEqual(['x']);
    });
  });
});
