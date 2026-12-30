import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CanvasNodeData } from '@/components/canvas/types';
import type { Session } from '@/session';
import { NodeRenderer } from '@/components/nodes/NodeRenderer';
import { makeRefNode } from '../../../core/graph/helpers';
import { createTestSession, renderInSession } from '../../../helpers/session';

vi.mock('@xyflow/react', () => ({
  Handle: () => <div />,
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function renderRef() {
  const data = { node: makeRefNode({ id: 'sub-1' }), nodeDef: undefined, isRef: true } as unknown as CanvasNodeData;
  return renderInSession(<NodeRenderer {...({ data } as Parameters<typeof NodeRenderer>[0])} />, session);
}

const badge = (c: HTMLElement) => c.querySelector('.arch-node-diff-badge.diff-badge-modified');

describe('SubsystemDiffBadge', () => {
  it("shows every level's counts on the ref node", () => {
    session.diff.setState({ enabled: true, nestedCounts: new Map([['sub-1', { added: 2, removed: 1, modified: 3 }]]) });
    expect(badge(renderRef().container)?.textContent).toBe('+2 −1 ~3');
  });

  it('shows nothing when the counts are all zero', () => {
    session.diff.setState({ enabled: true, nestedCounts: new Map([['sub-1', { added: 0, removed: 0, modified: 0 }]]) });
    expect(badge(renderRef().container)).toBeNull();
  });

  it('shows nothing while the overlay is off', () => {
    session.diff.setState({ enabled: false, nestedCounts: new Map([['sub-1', { added: 2, removed: 1, modified: 3 }]]) });
    expect(badge(renderRef().container)).toBeNull();
  });
});
