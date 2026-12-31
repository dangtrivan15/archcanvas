import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { stringify } from 'yaml';
import { moves } from '../../helpers/viewportMoves';

// Every viewport move the canvas makes, in order, with what reaches it through session.view.
vi.mock('@xyflow/react', async (importOriginal) =>
  (await import('../../helpers/viewportMoves')).logViewportMoves(await importOriginal()),
);
vi.mock('@/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/session')>();
  return { ...real, createSession: vi.fn(real.createSession) };
});

import { ArchCanvas, type ArchCanvasEvent, type ArchCanvasHandle, type ProjectFile } from '@/embed';
import { createSession, type Session } from '@/session';
import { revealNode } from '@/lib/revealNode';
import { useUiStore } from '@/store/uiStore';

/** A reveal in the real box that opens another canvas: what moves the view once that canvas arrives. */

const y = (d: unknown) => stringify(d);
const svc = (id: string) => ({ id, type: 'compute/service' });
const FILES: ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: y({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes: [svc('web'), { id: 'orders', ref: 'orders.yaml' }], edges: [] }) },
  { path: 'archcanvas/orders.yaml', content: y({ id: 'orders', type: 'compute/service', nodes: [svc('api'), svc('events')] }) },
];
/** A node reveal's fit: `revealNode`'s own options. */
const NODE_FIT = 'fitView nodes=events padding=0.3';
/** The whole-canvas fit the canvas's fit-view command makes (no padding of its own). */
const CANVAS_FIT = 'fitView nodes=ALL padding=undefined';

const initialUi = useUiStore.getState();
afterEach(async () => {
  cleanup();
  // The box unmounts its own root a microtask after the host's.
  await act(async () => {});
  vi.restoreAllMocks();
  useUiStore.setState(initialUi, true);
});

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** Mounts one box, waits for its first events and its opening fit, then forgets every move so far. */
async function mount(files: ProjectFile[] = FILES) {
  moves.length = 0;
  const events: ArchCanvasEvent[] = [];
  const handle = createRef<ArchCanvasHandle>();
  render(<ArchCanvas ref={handle} contractVersion={1} mode="view" files={files} onEvent={(e) => void events.push(e)} />);
  await waitFor(() => expect(events.map((e) => e.type)).toContain('issues'), { timeout: 5000 });
  await waitFor(() => expect(moves).toContain('fitView nodes=ALL padding=0.1'), { timeout: 5000 });
  moves.length = 0;
  const session = vi.mocked(createSession).mock.results.at(-1)!.value as Session;
  return { handle: handle.current!, session };
}

/** Runs `run`, waits for the first move after it, then past the arrival fit's 500 ms safety timer and its frame. */
async function movesAfter(run: () => void): Promise<string[]> {
  run();
  await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
  await wait(800);
  return [...moves];
}

describe('a reveal that opens another canvas', () => {
  it("reveal('orders:events') from the root ends on a fit of events, after the canvas's own arrival fit", async () => {
    const { handle } = await mount();
    expect(await movesAfter(() => act(() => void expect(handle.reveal('orders:events')).toBe(true)))).toEqual([NODE_FIT]);
  }, 15_000);

  it("reveal('orders') on a canvas with a saved view fits the whole canvas instead of restoring that view", async () => {
    const { handle, session } = await mount();
    act(() => session.navigation.getState().saveViewport('orders', { x: 40, y: 50, zoom: 1.5 }));
    expect(await movesAfter(() => act(() => void expect(handle.reveal('orders')).toBe(true)))).toEqual([CANVAS_FIT]);
  }, 15_000);

  it("the Validation panel's revealNode across canvases ends on a fit of the node", async () => {
    const { session } = await mount();
    expect(await movesAfter(() => act(() => revealNode(session, 'orders', 'events')))).toEqual([NODE_FIT]);
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['events']);
  }, 15_000);

  it('two reveals of nodes on that canvas in one tick end on a fit of the second, with no fit of the canvas still shown', async () => {
    const { handle } = await mount();
    const both = () =>
      act(() => {
        expect(handle.reveal('orders:api')).toBe(true);
        expect(handle.reveal('orders:events')).toBe(true);
      });
    expect(await movesAfter(both)).toEqual([NODE_FIT]);
  }, 15_000);
});

describe('a reveal on the canvas shown before that canvas has been framed', () => {
  it("sent on ready, ends on a fit of the node: the box's opening fit, still waiting, frames it instead of the whole canvas", async () => {
    moves.length = 0;
    const handle = createRef<ArchCanvasHandle>();
    let revealed: boolean | undefined;
    const onEvent = (e: ArchCanvasEvent) => {
      if (e.type === 'ready') revealed = handle.current!.reveal('main:web');
    };
    render(<ArchCanvas ref={handle} contractVersion={1} mode="view" files={FILES} onEvent={onEvent} />);
    await waitFor(() => expect(revealed).toBe(true), { timeout: 5000 });
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    // Past the opening fit's 500 ms safety timer and its frame: nothing may move the view after the reveal's fit.
    await wait(800);

    expect(moves).toEqual(['fitView nodes=web padding=0.3']);
  }, 15_000);

  it('sent as a re-armed fit starts to wait (the late types), is framed by that fit instead of the whole canvas', async () => {
    const { handle, session } = await mount();
    const { registry } = session.types.getState();
    act(() => session.types.setState({ status: 'loading' }));

    // The project's own types arriving re-arm the canvas's fit (useLateTypesRefit); the reveal comes in the same tick.
    const typesThenReveal = () =>
      act(() => {
        session.types.setState({ status: 'ready', registry: { ...registry! } });
        expect(handle.reveal('main:web')).toBe(true);
      });
    expect(await movesAfter(typesThenReveal)).toEqual(['fitView nodes=web padding=0.3']);
  }, 15_000);
});

describe('a reveal on a canvas whose arrival found nothing to frame', () => {
  it('fits at once: it is not left waiting for an arrival fit that will not come', async () => {
    const main = { apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes: [svc('web'), { id: 'orders', ref: 'orders.yaml' }, { id: 'empty', ref: 'empty.yaml' }], edges: [] };
    const { handle, session } = await mount([
      { path: 'archcanvas/main.yaml', content: y(main) },
      FILES[1],
      { path: 'archcanvas/empty.yaml', content: y({ id: 'empty', type: 'compute/service', nodes: [] }) },
    ]);
    act(() => session.navigation.getState().openPath(['empty']));
    // Past its arrival, which takes the skip: nothing to frame.
    await wait(800);
    const command = vi.fn();
    const commands = session.view.command!;
    session.view.command = (c) => {
      command(c);
      commands(c);
    };

    act(() => void expect(handle.reveal('empty')).toBe(true));
    expect(command).toHaveBeenCalledWith({ type: 'fit-view' });
    expect(session.view.focus).toBeNull();
  }, 15_000);
});
