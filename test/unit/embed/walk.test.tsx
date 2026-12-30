import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import { stringify } from 'yaml';

// Every viewport move the canvas or the walk makes, in order: the walk's fit and the canvas's arrival fit both go
// through the instance useReactFlow returns (the walk reaches it through session.view).
const moves: string[] = [];
vi.mock('@xyflow/react', async (importOriginal) => {
  const real = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...real,
    useReactFlow: () => {
      const rf = real.useReactFlow();
      return useMemo(
        () => ({
          ...rf,
          fitView: (o?: { nodes?: { id: string }[]; padding?: unknown }) => {
            moves.push(`fitView nodes=${o?.nodes ? o.nodes.map((n) => n.id).join(',') : 'ALL'} padding=${JSON.stringify(o?.padding)}`);
            return rf.fitView(o as never);
          },
          setViewport: (v: unknown, o?: unknown) => {
            moves.push(`setViewport ${JSON.stringify(v)}`);
            return rf.setViewport(v as never, o as never);
          },
        }),
        [rf],
      );
    },
  };
});
vi.mock('@/session', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/session')>();
  return { ...real, createSession: vi.fn(real.createSession) };
});

import { ArchCanvas, type ArchCanvasEvent, type ChangeNote, type ProjectFile } from '@/embed';
import { createSession, type Session } from '@/session';
import { useUiStore } from '@/store/uiStore';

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
  const result = render(
    <ArchCanvas contractVersion={1} mode="view" files={files} baseline={BEFORE} changeNotes={changeNotes} onEvent={(e) => void events.push(e)} />,
  );
  const host = result.container.firstElementChild as HTMLElement;
  await waitFor(() => expect(events.map((e) => e.type)).toContain('issues'), { timeout: 5000 });
  const session = vi.mocked(createSession).mock.results.at(-1)!.value as Session;
  const options = () => [...host.shadowRoot!.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
  const row = (text: string) => options().find((o) => o.textContent?.includes(text))!;
  return { host, session, options, row };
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

  it("is taken once: the canvas opened next arrives with its own fit, as without a walk", async () => {
    const { row, session } = await mount(AFTER, NOTES);
    await afterOpeningFit();
    act(() => row('New API').click());
    await waitFor(() => expect(moves).toEqual([`fitView nodes=api padding=${WALK_PADDING}`]), { timeout: 5000 });
    moves.length = 0;

    act(() => session.navigation.getState().goToRoot());
    await waitFor(() => expect(moves.length).toBeGreaterThan(0), { timeout: 5000 });
    await wait(800);

    expect(moves).toEqual(['fitView nodes=ALL padding=0.1']);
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

describe('the chosen row', () => {
  it('is scrolled into view inside the shadow root once it shows as chosen', async () => {
    const calls: { el: Element; selected: string | null; options: unknown }[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, options?: unknown) {
      calls.push({ el: this, selected: this.getAttribute('aria-selected'), options });
    });
    const { row } = await mount(AFTER, NOTES);

    act(() => row('Web').click());

    expect(calls).toEqual([{ el: row('Web'), selected: 'true', options: { block: 'nearest' } }]);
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
