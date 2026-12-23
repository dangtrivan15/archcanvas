import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Profiler, type ComponentProps } from 'react';
import { act } from '@testing-library/react';
import type { CanvasNodeData } from '@/components/canvas/types';
import type { Canvas } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { NodeRenderer } from '@/components/nodes/NodeRenderer';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

vi.mock('@xyflow/react', () => ({
  Handle: () => <div />,
  Position: { Left: 'left', Right: 'right' },
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const loaded = (data: Canvas, filePath: string) => ({ filePath, data });

function open(subName: string, extra: Record<string, unknown> = {}, extendsName?: string) {
  const root = loaded(c({ nodes: [{ id: 'sub', ref: 'sub.yaml' }, { id: 'plain', type: 'compute/service' }], ...extra }), 'archcanvas/main.yaml');
  const sub = loaded(c({ displayName: subName }), 'archcanvas/sub.yaml');
  session.file.setState({
    project: {
      root,
      canvases: new Map([[ROOT_CANVAS_KEY, root], ['sub', sub]]),
      byFile: new Map(),
      errors: [],
      extends: extendsName,
    } as never,
  });
}

const nodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: { name: 'service', namespace: 'compute', version: '1.0', displayName: 'Service', description: '', icon: 'Box', shape: 'rectangle' },
  spec: {},
} as unknown as NodeDef;

function renderNode(data: Partial<CanvasNodeData>) {
  let renders = 0;
  const view = renderInSession(
    <Profiler id="n" onRender={() => { renders += 1; }}>
      <NodeRenderer {...({ data } as ComponentProps<typeof NodeRenderer>)} />
    </Profiler>, session
  );
  return { view, renders: () => renders };
}

describe('NodeRenderer subscriptions', () => {
  beforeEach(() => {
    session.file.setState({ project: null });
    session.base.getState().reset();
  });

  it('a node that is not a ref does not re-render for project or base changes', () => {
    open('Sub');
    const { renders } = renderNode({ node: { id: 'plain', type: 'compute/service', displayName: 'Plain' } as never, nodeDef, isRef: false });
    const before = renders();
    act(() => open('Renamed sub', { description: 'edited' }));
    act(() => session.base.setState({ version: 5, status: 'loading' }));
    expect(renders()).toBe(before);
  });

  it('a ref node shows its subsystem\'s name, and changes only when that name does', () => {
    open('Sub');
    const { view, renders } = renderNode({ node: { id: 'sub', ref: 'sub.yaml' } as never, isRef: true });
    expect(view.container.textContent).toContain('Sub');
    const before = renders();
    act(() => open('Sub', { description: 'an edit elsewhere' }));
    expect(renders()).toBe(before);
    act(() => open('Renamed'));
    expect(view.container.textContent).toContain('Renamed');
    expect(renders()).toBe(before + 1);
  });
});
