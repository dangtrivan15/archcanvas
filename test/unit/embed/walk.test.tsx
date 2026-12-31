import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { stringify } from 'yaml';
import { moves } from '../../helpers/viewportMoves';

// Every viewport move the canvas or the walk makes, in order: the walk's fit and the canvas's arrival fit both go
// through the instance useReactFlow returns (the walk reaches it through session.view).
vi.mock('@xyflow/react', async (importOriginal) =>
  (await import('../../helpers/viewportMoves')).logViewportMoves(await importOriginal()),
);
vi.mock('@/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/session')>();
  return { ...real, createSession: vi.fn(real.createSession) };
});

import { ArchCanvas, type ArchCanvasEvent, type ChangeNote, type ProjectFile } from '@/embed';
import { createSession, type Session } from '@/session';
import { useUiStore } from '@/store/uiStore';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';

/** The walk in the real box, behind its shadow root: what a step moves, what it scrolls, and what it warns of. */

const y = (d: unknown) => stringify(d);
const svc = (id: string, displayName?: string) => ({ id, type: 'compute/service', ...(displayName ? { displayName } : {}) });
const main = (nodes: unknown[]) => y({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes, edges: [] });
const orders = (nodes: unknown[]): ProjectFile => ({ path: 'archcanvas/orders.yaml', content: y({ id: 'orders', type: 'compute/service', nodes }) });
const BEFORE: ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: main([svc('web'), { id: 'orders', ref: 'orders.yaml' }]) },
  orders([svc('api', 'Old API'), svc('db')]),
];
// `web` renamed on the root, `api` renamed inside `orders`.
const AFTER: ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: main([svc('web', 'Web'), { id: 'orders', ref: 'orders.yaml' }]) },
  orders([svc('api', 'New API'), svc('db')]),
];
// AFTER with `web` renamed again: a new copy, so new steps.
const AFTER_AGAIN: ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: main([svc('web', 'Web front'), { id: 'orders', ref: 'orders.yaml' }]) },
  orders([svc('api', 'New API'), svc('db')]),
];
// Every node of `orders` removed: the canvas has only the ghosts of the removed ones to show.
const EMPTIED: ProjectFile[] = [
  { path: 'archcanvas/main.yaml', content: main([svc('web'), { id: 'orders', ref: 'orders.yaml' }]) },
  orders([]),
];
const NOTES: ChangeNote[] = [
  { address: 'orders:api', why: 'Renamed.' },
  { address: 'main:nowhere', why: 'Matches nothing.' },
];
/** The walk's fit with the list open: per side, with the list's right edge (0 in happy-dom) plus its gap on the left. */
const WALK_PADDING = JSON.stringify({ top: 0.3, right: 0.3, bottom: 0.3, left: '15px' });

const initialUi = useUiStore.getState();
afterEach(async () => {
  cleanup();
  // The box unmounts its own root a microtask after the host's.
  await act(async () => {});
  vi.restoreAllMocks();
  useUiStore.setState(initialUi, true);
});

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** Mounts one box with a baseline and waits until it has sent `issues`, the last of its first events. */
async function mount(files: ProjectFile[], changeNotes?: ChangeNote[]) {
  moves.length = 0;
  const events: ArchCanvasEvent[] = [];
  const box = (shown: ProjectFile[]) => (
    <ArchCanvas contractVersion={1} mode="view" files={shown} baseline={BEFORE} changeNotes={changeNotes} onEvent={(e) => void events.push(e)} />
  );
  const result = render(box(files));
  const host = result.container.firstElementChild as HTMLElement;
  await waitFor(() => expect(events.map((e) => e.type)).toContain('issues'), { timeout: 5000 });
  const session = vi.mocked(createSession).mock.results.at(-1)!.value as Session;
  const options = () => [...host.shadowRoot!.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
  const row = (text: string) => options().find((o) => o.textContent?.includes(text))!;
  return { host, session, options, row, rerender: (shown: ProjectFile[]) => result.rerender(box(shown)) };
}

/** Waits for the canvas's opening fit, then forgets every move so far: what a test reads is what came after. */
async function afterOpeningFit() {
  await waitFor(() => expect(moves).toContain('fitView nodes=ALL padding=0.1'), { timeout: 5000 });
  moves.length = 0;
}

describe('a walk step that opens another canvas', () => {
  it("ends on a fit of the step's element: the canvas's arrival fit frames it instead of the whole canvas", async () => {
    const { row } = await mount(AFTER, NOTES);
    await afterOpeningFit();

    act(() => row('New API').click());
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    // Past the arrival fit's 500 ms safety timer and its frame: nothing may move the view after the step's fit.
    await wait(800);

    expect(moves).toEqual([`fitView nodes=api padding=${WALK_PADDING}`]);
  }, 15_000);

  it("chosen while the box's opening fit still waits, it ends on the step's fit all the same", async () => {
    const { row } = await mount(AFTER, NOTES);
    // At `issues` the opening fit is usually still waiting on its 500 ms safety timer; had it run, it is not counted.
    moves.length = 0;

    act(() => row('New API').click());
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    await wait(800);

    expect([...new Set(moves)]).toEqual([`fitView nodes=api padding=${WALK_PADDING}`]);
  }, 15_000);

  it('frames a removed element on a canvas with nothing else to frame', async () => {
    const { row } = await mount(EMPTIED);
    await afterOpeningFit();

    act(() => row('Old API').click());
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    await wait(800);

    expect(moves).toEqual([`fitView nodes=api padding=${WALK_PADDING}`]);
  }, 15_000);

  it("is taken once: the canvas opened next arrives as without a walk, restoring the view the step left it with", async () => {
    const { row, session } = await mount(AFTER, NOTES);
    await afterOpeningFit();
    act(() => row('New API').click());
    await waitFor(() => expect(moves).toEqual([`fitView nodes=api padding=${WALK_PADDING}`]), { timeout: 5000 });
    const left = session.navigation.getState().savedViewports[ROOT_CANVAS_KEY];
    expect(left).toBeDefined();
    moves.length = 0;

    act(() => session.navigation.getState().goToRoot());
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    await wait(800);

    expect(moves).toEqual([`setViewport ${JSON.stringify(left)}`]);
  }, 15_000);
});

/** The breadcrumb's button for `name`, inside the box's shadow root. */
const crumb = (host: HTMLElement, name: string) =>
  [...host.shadowRoot!.querySelectorAll<HTMLElement>('[data-testid="breadcrumb"] button')].find((b) => b.textContent === name)!;

describe('a walk step that leaves a canvas', () => {
  it('saves the view that canvas had, as a dive does: going back by its breadcrumb restores it', async () => {
    const { host, row, session } = await mount(AFTER, NOTES);
    await afterOpeningFit();
    const left = { x: 12, y: 34, zoom: 1.25 };
    act(() => void session.view.reactFlow!.setViewport(left));

    act(() => row('New API').click());
    await waitFor(() => expect(moves).toContain(`fitView nodes=api padding=${WALK_PADDING}`), { timeout: 5000 });
    expect(session.navigation.getState().savedViewports[ROOT_CANVAS_KEY]).toEqual(left);
    // Past the step's hold on navigation, which ignores a breadcrumb jump as a dive's does.
    await wait(400);
    moves.length = 0;

    act(() => crumb(host, 'Root').click());
    await waitFor(() => expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY), { timeout: 5000 });
    // Past the root's arrival fit, which restores the view saved for it.
    await wait(800);

    expect(moves.at(-1)).toBe(`setViewport ${JSON.stringify(left)}`);
  }, 15_000);

  it("chosen during a breadcrumb jump, waits for that jump, then opens its own canvas and ends on its element's fit", async () => {
    const { host, row, session } = await mount(AFTER, NOTES);
    await afterOpeningFit();
    act(() => session.navigation.getState().openPath(['orders']));
    await wait(800);
    moves.length = 0;

    // The jump zooms out of `orders` before it switches to the root; the step, on `orders`, comes during that zoom.
    act(() => crumb(host, 'Root').click());
    act(() => row('New API').click());
    const STEP_FIT = `fitView nodes=api padding=${WALK_PADDING}`;
    await waitFor(() => expect(moves).toContain(STEP_FIT), { timeout: 5000 });
    await wait(800);

    expect(session.navigation.getState().currentCanvasId).toBe('orders');
    expect(moves.at(-1)).toBe(STEP_FIT);
  }, 15_000);
});

describe('a walk step and canvases left in quick succession', () => {
  it('waiting for a breadcrumb jump, is dropped when new files take its canvas away: the box stays where the jump went', async () => {
    const { host, row, session, rerender } = await mount(AFTER, NOTES);
    await afterOpeningFit();
    act(() => session.navigation.getState().openPath(['orders']));
    await wait(800);
    moves.length = 0;

    act(() => crumb(host, 'Root').click());
    act(() => row('New API').click());
    act(() => rerender([{ path: 'archcanvas/main.yaml', content: main([svc('web', 'Web')]) }]));
    await wait(1300);

    const nav = session.navigation.getState();
    expect(nav.currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(session.file.getState().getCanvas(nav.currentCanvasId)).toBeDefined();
    expect(moves).not.toContain(`fitView nodes=api padding=${WALK_PADDING}`);
  }, 15_000);

  it("chosen on a canvas with nothing to frame, entered before the canvas left had run its fit, is framed", async () => {
    const { row, session } = await mount(EMPTIED);
    await afterOpeningFit();
    act(() => session.navigation.getState().openPath(['orders']));
    await wait(800);
    // The root's arrival fit is still to run when `orders` is entered again, which takes the skip.
    act(() => session.navigation.getState().goToRoot());
    act(() => session.navigation.getState().openPath(['orders']));
    moves.length = 0;

    act(() => row('Old API').click());
    // At once: the root's fit, left behind, holds nothing up on `orders`.
    await wait(100);
    expect(moves).toEqual([`fitView nodes=api padding=${WALK_PADDING}`]);
    await wait(1200);
    expect(moves).toEqual([`fitView nodes=api padding=${WALK_PADDING}`]);
  }, 15_000);
});

describe('a walk step on the canvas shown', () => {
  it("chosen while the box's opening fit still waits, that fit frames the step's element too", async () => {
    const { row } = await mount(AFTER, NOTES);
    moves.length = 0;

    act(() => row('Web').click());
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    await wait(800);

    expect([...new Set(moves)]).toEqual([`fitView nodes=web padding=${WALK_PADDING}`]);
  }, 15_000);
});

describe("a step's focus left on the canvas it was chosen on", () => {
  it('is dropped by new steps: a re-armed fit afterwards (the late types) frames the whole canvas', async () => {
    const { row, session, rerender } = await mount(AFTER, NOTES);
    await afterOpeningFit();
    act(() => row('Web').click());
    await waitFor(() => expect(moves).toEqual([`fitView nodes=web padding=${WALK_PADDING}`]), { timeout: 5000 });
    const before = session.diff.getState().steps;
    rerender(AFTER_AGAIN);
    await waitFor(() => expect(session.diff.getState().steps).not.toBe(before), { timeout: 5000 });
    await wait(100);
    moves.length = 0;

    // The project's own types arriving after the canvas was framed re-arm its fit (useLateTypesRefit).
    const { registry } = session.types.getState();
    act(() => session.types.setState({ status: 'loading' }));
    act(() => session.types.setState({ status: 'ready', registry: { ...registry! } }));
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    await wait(800);

    expect(moves).toEqual(['fitView nodes=ALL padding=0.1']);
  }, 15_000);

  it("is dropped as soon as that canvas is left, even for one whose fit waits for its nodes to be placed", async () => {
    const { row, session } = await mount(AFTER, NOTES);
    await afterOpeningFit();
    act(() => row('Web').click());
    await waitFor(() => expect(moves).toEqual([`fitView nodes=web padding=${WALK_PADDING}`]), { timeout: 5000 });
    moves.length = 0;
    const saved = { x: 40, y: 50, zoom: 1.5 };
    act(() => session.navigation.getState().saveViewport('__root__', saved));

    // `orders` is drawn for the first time: its nodes have no positions, so its fit waits while they are placed.
    act(() => session.navigation.getState().openPath(['orders']));
    act(() => session.navigation.getState().goToRoot());
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    await wait(800);

    expect(moves).toEqual([`setViewport ${JSON.stringify(saved)}`]);
  }, 15_000);
});

describe('the chosen row', () => {
  it('is scrolled into view inside the shadow root by the list alone: scrollIntoView, which scrolls the host page too, is never called', async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const { host, row } = await mount(AFTER, NOTES);
    const list = host.shadowRoot!.querySelector<HTMLElement>('[role="listbox"]')!;
    // The list shows one 40 px row from y=100; the second row sits below it.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const at = (top: number) => ({ top, bottom: top + 40, left: 0, right: 200, x: 0, y: top, width: 200, height: 40 }) as DOMRect;
      if (this === list) return at(100);
      if (this === row('Web')) return at(140 - list.scrollTop);
      return at(0);
    });

    act(() => row('Web').click());

    expect(row('Web').getAttribute('aria-selected')).toBe('true');
    expect(list.scrollTop).toBe(40);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('change notes that arrive before the diff', () => {
  it('warn once, naming only the note that matches no change', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { options } = await mount(AFTER, NOTES);
    await waitFor(() => expect(options()).toHaveLength(2));

    const fromList = warn.mock.calls.map((args) => args.join(' ')).filter((text) => text.startsWith('[ChangeList]'));
    expect(fromList).toEqual(['[ChangeList] Change notes match no change: main:nowhere']);
  });
});
