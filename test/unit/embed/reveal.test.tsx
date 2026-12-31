import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { stringify } from 'yaml';
import { moves } from '../../helpers/viewportMoves';

// Every viewport move the canvas makes, in order, with what reaches it through session.view.
vi.mock('@xyflow/react', async (importOriginal) =>
  (await import('../../helpers/viewportMoves')).logViewportMoves(await importOriginal()),
);
// The base a test's extending project opens, in place of the vendored copy a host would hand: asked anew on every load.
const baseOpener = vi.hoisted(() => ({ open: null as null | (() => Promise<unknown>) }));
vi.mock('@/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/session')>();
  const create = () => {
    const session = real.createSession();
    if (baseOpener.open) session.base.getState().setOpenerOverride((() => baseOpener.open!()) as never);
    return session;
  };
  return { ...real, createSession: vi.fn(create) };
});

import { ArchCanvas, type ArchCanvasEvent, type ArchCanvasHandle, type ProjectFile } from '@/embed';
import { createSession, type Session } from '@/session';
import { revealNode } from '@/lib/revealNode';
import { goToCanvas } from '@/lib/canvasChange';
import { useUiStore } from '@/store/uiStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';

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
  baseOpener.open = null;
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

/** Holds every animation frame asked for from now on, until `run` runs them. */
function holdFrames() {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) => frames.push(frame));
  return { run: () => act(() => frames.splice(0).forEach((frame) => frame(performance.now()))) };
}

/** Mounts one box and waits for its first events, with the opening fit still to come. */
async function mountWaiting(files: ProjectFile[] = FILES): Promise<Session> {
  moves.length = 0;
  const events: ArchCanvasEvent[] = [];
  render(<ArchCanvas contractVersion={1} mode="view" files={files} onEvent={(e) => void events.push(e)} />);
  await waitFor(() => expect(events.map((e) => e.type)).toContain('issues'), { timeout: 5000 });
  return vi.mocked(createSession).mock.results.at(-1)!.value as Session;
}

describe('an arrival fit taken from its wait, in the frame before it runs', () => {
  it('still counts as to come: a reveal in that frame is left for it, not framed over by it', async () => {
    const frames = holdFrames();
    const session = await mountWaiting();
    // Past the opening fit's 500 ms safety timer: the fit is taken, and its frame is held.
    await wait(800);
    expect(moves).toEqual([]);
    // The canvas maps its nodes again in that frame (a new copy of the canvases): its fit effect runs once more.
    const project = session.file.getState().project!;
    act(() => session.file.setState({ project: { ...project, canvases: new Map(project.canvases) } }));
    act(() => revealNode(session, ROOT_CANVAS_KEY, 'web'));

    frames.run();
    await wait(100);
    expect(moves).toEqual(['fitView nodes=web padding=0.3']);
  }, 15_000);

  it('run after the box has gone, publishes no framed canvas and moves nothing', async () => {
    const frames = holdFrames();
    const session = await mountWaiting();
    await wait(800);
    cleanup();
    await act(async () => {});

    frames.run();
    expect(session.view.framedCanvasId).toBeNull();
    expect(moves).toEqual([]);
  }, 15_000);
});

describe('an extending project', () => {
  const place = (x: number) => ({ position: { x, y: 0 } });
  const EXTENDING: ProjectFile[] = [
    {
      path: 'archcanvas/main.yaml',
      content: y({
        apiVersion: 'archcanvas/v1',
        project: { name: 'Shop' },
        extends: 'core',
        projects: { core: { path: 'core' } },
        nodes: [{ ...svc('web'), add: true, ...place(0) }, { id: 'orders', ref: 'orders.yaml', add: true, ...place(300) }],
        edges: [],
      }),
    },
    { path: 'archcanvas/orders.yaml', content: y({ id: 'orders', type: 'compute/service', nodes: [{ ...svc('api'), ...place(0) }] }) },
  ];
  const core = () => {
    const fs = new InMemoryFileSystem('core');
    fs.seed({ 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [{ ...svc('db'), ...place(600) }] }) });
    return fs;
  };
  const WEB_FIT = 'fitView nodes=web padding=0.3';

  /** Mounts the box on EXTENDING with its base still loading, until `arrive` hands it over. */
  async function mountLoading() {
    let arrive!: () => void;
    baseOpener.open = () => new Promise((resolve) => (arrive = () => resolve(core())));
    moves.length = 0;
    render(<ArchCanvas contractVersion={1} mode="view" files={EXTENDING} />);
    const session = await waitFor(() => {
      const made = vi.mocked(createSession).mock.results.at(-1)?.value as Session | undefined;
      expect(made?.view.reactFlow).toBeTruthy();
      return made!;
    }, { timeout: 5000 });
    // The canvas has drawn the project's own canvas and waits for the base, with no fit of its own until then.
    await wait(800);
    expect(session.base.getState().status).toBe('loading');
    return { session, arrive: () => act(() => arrive()) };
  }

  it('a reveal on the canvas shown while the base still loads is framed now, and again by the fit the base brings', async () => {
    const { session, arrive } = await mountLoading();
    expect(moves).toEqual([]);

    act(() => revealNode(session, ROOT_CANVAS_KEY, 'web'));
    // The base may never come: the reveal is framed on the canvas as it stands.
    expect(moves).toEqual([WEB_FIT]);

    arrive();
    await waitFor(() => expect(session.base.getState().status).toBe('ready'), { timeout: 5000 });
    await wait(800);
    // The canvas's first fit, once the base is in, frames the node again in place of the whole combined canvas.
    expect(moves).toEqual([WEB_FIT, WEB_FIT]);
  }, 15_000);

  it('a reveal on another canvas while the base still loads is framed once that canvas is shown', async () => {
    const { session } = await mountLoading();

    act(() => revealNode(session, 'orders', 'api'));
    await wait(800);

    expect(session.navigation.getState().currentCanvasId).toBe('orders');
    expect(moves).toEqual(['fitView nodes=api padding=0.3']);
  }, 15_000);

  it('a reveal in the tick the base arrives in is framed by the fit of the combined canvas, not framed over by it', async () => {
    let open: () => Promise<unknown> = () => Promise.reject(new Error('The base is not there.'));
    baseOpener.open = () => open();
    const session = await mountWaiting(EXTENDING);
    await waitFor(() => expect(moves).toContain('fitView nodes=ALL padding=0.1'), { timeout: 5000 });
    expect(session.base.getState().status).toBe('failed');
    moves.length = 0;

    open = async () => core();
    // From the store's own notice that the base is in, before the canvas has drawn the combined canvas.
    const stop = session.base.subscribe((state) => {
      if (state.status !== 'ready') return;
      stop();
      revealNode(session, ROOT_CANVAS_KEY, 'web');
    });
    await act(() => session.base.getState().reload());
    await wait(800);

    expect(moves).toEqual([WEB_FIT]);
  }, 15_000);

  it('a fit still waiting when a new load sends the base back to loading is dropped: a reveal while that base hangs is framed', async () => {
    baseOpener.open = () => Promise.reject(new Error('The base is not there.'));
    const session = await mountWaiting(EXTENDING);
    expect(session.base.getState().status).toBe('failed');
    // The opening fit is set and waits for its 500 ms safety timer when a new load restarts the base, which hangs.
    baseOpener.open = () => new Promise(() => {});
    act(() => void session.base.getState().load());
    expect(session.base.getState().status).toBe('loading');
    await wait(1500);
    moves.length = 0;

    act(() => revealNode(session, ROOT_CANVAS_KEY, 'web'));
    await wait(1500);

    expect(moves).toEqual([WEB_FIT]);
  }, 15_000);

  it('a canvas change while the base still loads saves no view: back after the base, the root is fitted to the combined canvas', async () => {
    const { session, arrive } = await mountLoading();
    // The view as it stands before the base: no fit of the root has framed it, so it is no view to come back to.
    act(() => goToCanvas(session, 'orders'));
    await wait(800);
    expect(session.navigation.getState().savedViewports[ROOT_CANVAS_KEY]).toBeUndefined();

    arrive();
    await waitFor(() => expect(session.base.getState().status).toBe('ready'), { timeout: 5000 });
    await wait(800);
    moves.length = 0;
    act(() => goToCanvas(session, ROOT_CANVAS_KEY));
    await wait(1200);

    expect(moves).toEqual(['fitView nodes=ALL padding=0.1']);
  }, 15_000);
});
