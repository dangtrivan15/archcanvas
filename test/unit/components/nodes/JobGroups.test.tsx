import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { JobGroups } from '@/components/nodes/JobGroups';
import type { JobGroupData } from '@/components/canvas/jobHandles';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../../helpers/session';
import { stackRegistry } from '../../../helpers/stackTypes';

// Handle needs ReactFlow's context; the groups' handles aren't what these tests are about.
vi.mock('@xyflow/react', () => ({
  Handle: ({ id }: { id?: string }) => <div data-handle-id={id} />,
  Position: { Left: 'left', Right: 'right' },
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.types.setState({ registry: stackRegistry() });
});

const group = (name: string, label: string): JobGroupData => ({ name, label, inbound: [], outbound: [] });
const GROUPS = [group('database', 'Database · database'), group('vectors', 'Vector Store · vectors')];

function renderGroups() {
  renderInSession(<JobGroups nodeId="pg" groups={GROUPS} />, session);
  return screen.getAllByTestId('job-group-label')[1];
}

const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 1, bubbles: true });
const press = (label: Element, x: number, y: number) => fireEvent.pointerDown(label, { ...at(x, y), button: 0 });
const move = (x: number, y: number) => document.dispatchEvent(new PointerEvent('pointermove', at(x, y)));
const release = (x: number, y: number) => document.dispatchEvent(new PointerEvent('pointerup', at(x, y)));

describe('JobGroups', () => {
  it('a pointer drag on a group label starts a job drag after 4px', () => {
    const label = renderGroups();
    // ReactFlow starts no node drag from it.
    expect(label).toHaveClass('nodrag');
    press(label, 100, 100);
    move(102, 102);
    expect(session.canvas.getState().jobDrag).toBeNull();
    move(104, 100);
    expect(session.canvas.getState().jobDrag).toEqual({ nodeId: 'pg', job: 'vectors', x: 104, y: 100 });
  });

  it('pointer down alone does not', () => {
    const label = renderGroups();
    press(label, 100, 100);
    expect(session.canvas.getState().jobDrag).toBeNull();
    release(100, 100);
    // The press is over: a later move is no drag.
    move(200, 200);
    expect(session.canvas.getState().jobDrag).toBeNull();
  });

  it('a press with another button, or from another pointer, drags nothing', () => {
    const label = renderGroups();
    fireEvent.pointerDown(label, { ...at(100, 100), button: 2 });
    move(200, 200);
    press(label, 100, 100);
    document.dispatchEvent(new PointerEvent('pointermove', { ...at(200, 200), pointerId: 2 }));
    expect(session.canvas.getState().jobDrag).toBeNull();
  });

  it('offers no drag before the types are loaded, in a view-only project, or in Pan mode', () => {
    const offered = () => {
      const { unmount } = renderInSession(<JobGroups nodeId="pg" groups={GROUPS} />, session);
      const label = screen.getAllByTestId('job-group-label')[1];
      const nodrag = label.classList.contains('nodrag');
      press(label, 100, 100);
      move(200, 200);
      release(200, 200);
      const dragged = session.canvas.getState().jobDrag !== null;
      unmount();
      return { nodrag, dragged };
    };

    session.types.setState({ registry: null });
    expect(offered()).toEqual({ nodrag: false, dragged: false });
    session.types.setState({ registry: stackRegistry() });

    session.file.setState({ source: { capabilities: { write: false } } as never });
    expect(offered()).toEqual({ nodrag: false, dragged: false });
    session.file.setState({ source: null });

    session.tool.getState().setMode('pan');
    expect(offered()).toEqual({ nodrag: false, dragged: false });
  });
});
