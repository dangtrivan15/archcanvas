import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createSession, type Session } from '@/session';
import { subscribeValidationAutoRun } from '@/store/validationStore';
import { useNavigationStore } from '@/store/navigationStore';
import type { FrameModel } from '@/core/frames/types';
import type { PlacementInput } from '@/core/layout/placement';
import type { Canvas, Node } from '@/types';
import { createTestSession } from '../../helpers/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const SIZE = { width: 140, height: 60 };

/** A model with one zone `z` holding `members`. */
function model(members: string[]): FrameModel {
  return { frames: new Map([['z', { members }]]) } as unknown as FrameModel;
}

const nodes = [{ id: 'z', position: { x: 0, y: 0 } }] as unknown as Node[];
const rects = new Map([['z', { x: 50, y: 60, width: 100, height: 100 }]]);

describe('placement store', () => {
  it('placement results, frame memory and in-flight runs are per session', async () => {
    const a = createSession();
    const b = createSession();

    // Frame memory: a zone drawn round members, then emptied, is drawn where its frame was.
    a.placement.getState().rememberFrames('c', model(['n']), nodes, rects);
    expect(a.placement.getState().emptiedSpots('c', model([]), nodes).get('z')).toEqual({ x: 50, y: 60 });
    expect(b.placement.getState().emptiedSpots('c', model([]), nodes).size).toBe(0);

    // In-flight runs: a's run for this key does not stop b from starting its own.
    const input: PlacementInput = { canvas: { nodes: [{ id: 'n1', type: 'x', displayName: 'N1' }], edges: [] } as Canvas };
    a.placement.getState().ensure('c', input);
    b.placement.getState().ensure('c', input);
    await vi.waitFor(() => {
      expect(a.placement.getState().results.get('c')).toBeDefined();
      expect(b.placement.getState().results.get('c')).toBeDefined();
    });

    // Results: resetting a leaves b's alone.
    a.placement.getState().reset();
    expect(a.placement.getState().results.size).toBe(0);
    expect(b.placement.getState().results.get('c')).toBeDefined();
    expect(a.placement.getState().emptiedSpots('c', model([]), nodes).size).toBe(0);
  });

  it('reset clears node sizes of its own session', () => {
    const a = createSession();
    const b = createSession();
    a.nodeSize.getState().record('c', [['n', SIZE]]);
    b.nodeSize.getState().record('c', [['n', SIZE]]);

    a.placement.getState().reset();

    expect(a.nodeSize.getState().sizes.size).toBe(0);
    expect(b.nodeSize.getState().sizes.get('c')?.get('n')).toEqual(SIZE);
  });
});

describe('validation auto-run', () => {
  const made: Session[] = [];
  const defaultCanvasId = useNavigationStore.getState().currentCanvasId;

  afterEach(() => {
    vi.useRealTimers();
    for (const s of made.splice(0)) s.dispose();
    session.navigation.setState({ currentCanvasId: defaultCanvasId });
  });

  it('debounces per session and stops on dispose', () => {
    vi.useFakeTimers();
    const a = createSession();
    const b = createSession();
    made.push(a, b);
    const runA = vi.spyOn(a.validation.getState(), 'runValidation').mockImplementation(() => null as never);
    const runB = vi.spyOn(b.validation.getState(), 'runValidation').mockImplementation(() => null as never);
    subscribeValidationAutoRun(a);
    subscribeValidationAutoRun(b);

    a.navigation.setState({ currentCanvasId: 'first' });
    vi.advanceTimersByTime(400);
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).not.toHaveBeenCalled();

    b.navigation.setState({ currentCanvasId: 'first' });
    vi.advanceTimersByTime(400);
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).toHaveBeenCalledTimes(1);

    a.dispose();
    a.navigation.setState({ currentCanvasId: 'second' });
    vi.advanceTimersByTime(400);
    expect(runA).toHaveBeenCalledTimes(1);
    expect(runB).toHaveBeenCalledTimes(1);
  });

  it('calling subscribeValidationAutoRun twice for one session returns the same disposer', () => {
    const s = createSession();
    const first = subscribeValidationAutoRun(s);
    expect(subscribeValidationAutoRun(s)).toBe(first);
    s.dispose();
  });
});

describe('zone dialog store', () => {
  it('ask on a disposed session settles as dismissed at once', async () => {
    const s = createSession();
    s.dispose();

    await expect(
      s.zoneDialog.getState().ask({ kind: 'move', title: 't', rows: [], confirmLabel: 'ok', declineLabel: 'no' }),
    ).resolves.toBe('dismissed');
    expect(s.zoneDialog.getState().pending).toBeNull();
  });

  it('a pending zone-dialog ask settles as dismissed when its session is disposed', async () => {
    const s = createSession();
    const answer = s.zoneDialog.getState().ask({
      kind: 'move',
      title: 't',
      rows: [],
      confirmLabel: 'ok',
      declineLabel: 'no',
    });
    expect(s.zoneDialog.getState().pending).not.toBeNull();

    s.dispose();

    await expect(answer).resolves.toBe('dismissed');
    expect(s.zoneDialog.getState().pending).toBeNull();
  });

  it('a session built after dispose of another is unaffected', () => {
    const a: Session = createSession();
    const b: Session = createSession();
    void a.zoneDialog.getState().ask({ kind: 'create', title: 't', rows: [], confirmLabel: 'ok', declineLabel: 'no' });
    expect(a.zoneDialog.getState().pending).not.toBeNull();
    expect(b.zoneDialog.getState().pending).toBeNull();
    a.dispose();
    expect(b.zoneDialog.getState().pending).toBeNull();
  });
});

describe('diff store', () => {
  it('diff state is per session', () => {
    const a = createSession();
    const b = createSession();

    a.diff.getState().enable();

    expect(a.diff.getState().enabled).toBe(true);
    expect(b.diff.getState().enabled).toBe(false);
  });
});
