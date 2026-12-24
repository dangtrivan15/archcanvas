import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CanvasNodeData, KeyArg, NodeBadges } from '@/components/canvas/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { InlineNode } from '@/types/schema';

// Mock @xyflow/react
vi.mock('@xyflow/react', () => ({
  Handle: ({ type, position, id, title }: {
    type: string;
    position: string;
    id?: string;
    title?: string;
  }) => (
    <div
      data-testid={`handle-${type}`}
      data-handle-type={type}
      data-handle-position={position}
      data-handle-id={id}
      data-handle-title={title}
    />
  ),
  Position: { Left: 'left', Right: 'right' },
}));

// Mock diffStore — SubsystemDiffBadge (rendered inside ref-nodes) uses useDiffStore
vi.mock('@/store/diffStore', () => {
  const hook = (selector?: (s: any) => any) => {
    const state = { enabled: false, canvasDiffs: new Map() };
    if (selector) return selector(state);
    return state;
  };
  hook.getState = () => ({ enabled: false, canvasDiffs: new Map() });
  return { useDiffStore: hook };
});

// Mock fileStore
vi.mock('@/store/fileStore', () => {
  const state = {
    project: { canvases: new Map() },
    getCanvas: () => undefined,
  };
  const hook = (selector?: (s: typeof state) => any) => {
    if (selector) return selector(state);
    return state;
  };
  hook.getState = () => state;
  return { useFileStore: hook };
});

// Import AFTER mocks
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

function makeProps(data: CanvasNodeData): { data: CanvasNodeData } {
  return { data };
}

// ------------------------------------------------------------------ tests

describe('NodeRenderer — key args display', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders key args when present', () => {
    const keyArgs: KeyArg[] = [
      { name: 'replicas', value: 3 },
      { name: 'tier', value: 'pro' },
    ];

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          keyArgs,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.textContent).toContain('replicas');
    expect(container.textContent).toContain('3');
    expect(container.textContent).toContain('tier');
    expect(container.textContent).toContain('pro');
    expect(container.querySelector('.arch-node-key-args')).toBeTruthy();
  });

  it('does not render key args section when empty', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          keyArgs: [],
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.querySelector('.arch-node-key-args')).toBeNull();
  });

  it('does not render key args section when undefined', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.querySelector('.arch-node-key-args')).toBeNull();
  });
});

describe('NodeRenderer — metadata badges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders notes badge when hasNotes is true', () => {
    const badges: NodeBadges = { hasNotes: true, hasCodeRefs: false, childCount: 0 };

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          badges,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.querySelector('.arch-node-badges')).toBeTruthy();
    const notes = container.querySelector<HTMLButtonElement>('button[data-badge="notes"]');
    expect(notes?.type).toBe('button');
    expect(notes?.getAttribute('aria-label')).toBe('Open notes');
    expect(notes?.title).toBe('Open notes');
    expect(container.querySelector('[data-badge="codeRefs"]')).toBeNull();
  });

  it('renders code refs badge when hasCodeRefs is true', () => {
    const badges: NodeBadges = { hasNotes: false, hasCodeRefs: true, childCount: 0 };

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          badges,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    const code = container.querySelector<HTMLButtonElement>('button[data-badge="codeRefs"]');
    expect(code?.getAttribute('aria-label')).toBe('Open code references');
    expect(container.querySelector('[data-badge="notes"]')).toBeNull();
  });

  it('renders child count badge when childCount > 0', () => {
    const badges: NodeBadges = { hasNotes: false, hasCodeRefs: false, childCount: 5 };

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          badges,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    const count = container.querySelector<HTMLButtonElement>('button[data-badge="children"]');
    expect(count?.getAttribute('aria-label')).toBe('Open My Service (5 nodes inside)');
    expect(count?.textContent).toBe('5');
  });

  it('names one node inside in the singular', () => {
    const badges: NodeBadges = { hasNotes: false, hasCodeRefs: false, childCount: 1 };

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          badges,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.querySelector('[data-badge="children"]')?.getAttribute('aria-label')).toBe('Open My Service (1 node inside)');
  });

  it('ends the icons with one "…" mark, hidden from assistive tech, and counts the icons for the stylesheet', () => {
    const badges: NodeBadges = { hasNotes: true, hasCodeRefs: true, childCount: 0 };

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          badges,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    const strip = container.querySelector('.arch-node-badges')!;
    expect([...strip.children].map((el) => el.getAttribute('data-badge') ?? el.className)).toEqual([
      'notes',
      'codeRefs',
      'arch-node-badge-more',
    ]);
    expect(strip.lastElementChild?.getAttribute('aria-hidden')).toBe('true');
    // Not selected: the icons stay out of the Tab order.
    expect([...strip.querySelectorAll('button')].map((b) => b.tabIndex)).toEqual([-1, -1]);
    const node = container.querySelector<HTMLElement>('.arch-node')!;
    expect(node.classList.contains('has-badges')).toBe(true);
    expect(node.style.getPropertyValue('--badge-count')).toBe('2');
  });

  it('does not render badges section when all flags are false/zero', () => {
    const badges: NodeBadges = { hasNotes: false, hasCodeRefs: false, childCount: 0 };

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          badges,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.querySelector('.arch-node-badges')).toBeNull();
  });
});

describe('NodeRenderer — child summary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders child summary text for RefNodes', () => {
    const refNode = { id: 'ref-1', ref: 'sub.yaml' } as any;

    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: refNode,
          nodeDef: undefined,
          isSelected: false,
          isRef: true,
          childSummary: '3 compute · 2 data',
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.textContent).toContain('3 compute · 2 data');
    expect(container.querySelector('.arch-node-child-summary')).toBeTruthy();
  });

  it('does not render child summary when undefined', () => {
    const { container } = renderInSession(
      <NodeRenderer
        {...(makeProps({
          node: makeInlineNode(),
          nodeDef: makeNodeDef(),
          isSelected: false,
          isRef: false,
          childSummary: undefined,
        }) as Parameters<typeof NodeRenderer>[0])}
      />, session
    );

    expect(container.querySelector('.arch-node-child-summary')).toBeNull();
  });
});
