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
async function mount() {
  moves.length = 0;
  const events: ArchCanvasEvent[] = [];
  const handle = createRef<ArchCanvasHandle>();
  render(<ArchCanvas ref={handle} contractVersion={1} mode="view" files={FILES} onEvent={(e) => void events.push(e)} />);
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
});
