import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Canvas } from '@/types';
import type { Session } from '@/session';
import { ChangeList } from '@/components/canvas/ChangeList';
import { CanvasKey } from '@/components/canvas/CanvasKey';
import { RightPanelOverlay } from '@/components/layout/RightPanel';
import { minRoomPx, revealStep } from '@/lib/revealStep';
import { useDiffStore } from '@/store/diffStore';
import { useUiStore } from '@/store/uiStore';
import { makeCanvas, makeNode, makeRefNode, makeEdge } from '../../../core/graph/helpers';
import { createTestSession, openInSession, renderInSession } from '../../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../../helpers/guest';

// The walk's own moves are mocked; the room its fit keeps (minRoomPx) is the real rule, which the sheet's cap follows.
vi.mock('@/lib/revealStep', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/revealStep')>()),
  revealStep: vi.fn(),
}));

const ROOT = '__root__';
let session: Session;

// Steps, in default order: a (modified), c (added), d (removed), the edge a→c (added), then sub's x (added).
const baseRoot = makeCanvas({
  nodes: [makeNode({ id: 'a', displayName: 'Alfa' }), makeNode({ id: 'd', displayName: 'Delta' }), makeRefNode({ id: 'sub', ref: 'sub.yaml' })],
});
const currentRoot = makeCanvas({
  nodes: [makeNode({ id: 'a', displayName: 'Alpha' }), makeNode({ id: 'c', displayName: 'Gamma' }), makeRefNode({ id: 'sub', ref: 'sub.yaml' })],
  edges: [makeEdge({ from: { node: 'a' }, to: { node: 'c' } })],
});
const baseSub = makeCanvas({ displayName: 'Inner canvas' });
const currentSub = makeCanvas({ displayName: 'Inner canvas', nodes: [makeNode({ id: 'x', displayName: 'Xray' })] });

async function setUp(opts: { handed?: boolean; equal?: boolean } = {}) {
  const { handed = true, equal = false } = opts;
  await openInSession(session, {
    'archcanvas/main.yaml': { apiVersion: 'archcanvas/v1', ...currentRoot },
    'archcanvas/sub.yaml': { apiVersion: 'archcanvas/v1', ...currentSub },
  });
  const before = equal
    ? new Map<string, Canvas>([[ROOT, currentRoot], ['sub', currentSub]])
    : new Map<string, Canvas>([[ROOT, baseRoot], ['sub', baseSub]]);
  if (handed) session.diff.getState().setHanded({ canvases: before });
  session.diff.getState().computeFromCanvases(before, 'baseline');
}

const list = () => screen.getByRole('listbox', { name: 'Changes' });
const rows = () => within(list()).getAllByRole('option');
const rowTexts = () => rows().map((r) => r.textContent);
const chosen = () => rows().map((r) => r.getAttribute('aria-selected'));
/** The inset the list asks the walk's fit to keep clear: its right edge (0 in happy-dom) plus its gap. */
const INSET = { left: 15 };

/** The width of the element the list is drawn over, as the list measures it, and the observers watching it. */
let areaWidth = 0;
let resizes: Array<{ onResize: () => void; watching: boolean }> = [];

beforeEach(() => {
  vi.mocked(revealStep).mockClear();
  session = createTestSession();
  resizes = [];
  // happy-dom's own observer never calls back: this one calls back when a test resizes the canvas.
  vi.stubGlobal('ResizeObserver', class {
    private seen = { onResize: () => {}, watching: false };
    constructor(onResize: () => void) {
      this.seen.onResize = onResize;
      resizes.push(this.seen);
    }
    observe() { this.seen.watching = true; }
    unobserve() {}
    disconnect() { this.seen.watching = false; }
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Renders `ui` over a canvas `width` × `height` px: the list is drawn over the element it renders in. */
function show(ui = <ChangeList />, width = 1000, height = 600) {
  areaWidth = width;
  const area = document.body.appendChild(document.createElement('div'));
  Object.defineProperty(area, 'offsetWidth', { configurable: true, get: () => areaWidth });
  Object.defineProperty(area, 'offsetHeight', { configurable: true, get: () => height });
  return renderInSession(ui, session, { container: area });
}

/**
 * The list's and the Key's own stylesheets, in the page for this test. Vitest compiles imported CSS to an empty module,
 * but happy-dom resolves a `<style>` element's rules for getComputedStyle (selectors, rem to px; not layout).
 */
function withSheets(): void {
  const style = document.createElement('style');
  style.textContent = ['ChangeList.css', 'CanvasKey.css']
    .map((file) => readFileSync(resolve(__dirname, '../../../../src-web/components/canvas', file), 'utf8'))
    .join('\n');
  document.head.appendChild(style);
  onTestFinished(() => style.remove());
}

/** A computed length (`56px`, `calc(100% - 15px - 26px)`) in px, with `100%` standing for `whole` px. */
function pxAt(value: string, whole = 0): number {
  const expr = value
    .replace(/calc\(/g, '(')
    .replace(/(\d+(?:\.\d+)?)%/g, (_, n: string) => String((Number(n) / 100) * whole))
    .replace(/(\d+(?:\.\d+)?)px/g, '$1');
  if (expr === '' || !/^[\d\s.+\-*/()]+$/.test(expr)) throw new Error(`Not a length this reads: "${value}"`);
  return Function(`return (${expr});`)() as number;
}

/** The canvas the list is drawn over becomes `width` px wide. */
function resizeTo(width: number): void {
  areaWidth = width;
  act(() => resizes.filter((r) => r.watching).forEach((r) => r.onResize()));
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const bar = () => screen.getByTestId('change-bar');

/** Gives `el` the layout box happy-dom doesn't: what the list measures to keep the walk's fit clear of it. */
function layOut(el: HTMLElement, box: Partial<Record<'offsetLeft' | 'offsetTop' | 'offsetWidth' | 'offsetHeight', number | (() => number)>>) {
  for (const [key, value] of Object.entries(box)) {
    Object.defineProperty(el, key, { configurable: true, get: typeof value === 'function' ? value : () => value });
  }
}

describe('ChangeList', () => {
  it('renders nothing without a handed baseline', async () => {
    await setUp({ handed: false });
    const { container } = show();
    expect(container.innerHTML).toBe('');
  });

  it('shows "Changes (0)" and "No changes" with previous and next disabled for an equal baseline', async () => {
    await setUp({ equal: true });
    show();
    expect(screen.getByText('Changes (0)')).toBeTruthy();
    expect(screen.getByText('No changes')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Previous change' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next change' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens with the count, no row chosen, and previous disabled', async () => {
    await setUp();
    show();
    expect(screen.getByText('Changes (5)')).toBeTruthy();
    expect(chosen()).toEqual(['false', 'false', 'false', 'false', 'false']);
    expect((screen.getByRole('button', { name: 'Previous change' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next change' }) as HTMLButtonElement).disabled).toBe(false);
    expect(revealStep).not.toHaveBeenCalled();
  });

  it("lists rows in the notes' order, then the rest in the default order", async () => {
    await setUp();
    session.diff.getState().setChangeNotes([{ address: 'sub:x', why: 'Needed' }, { address: 'main:c', why: 'New' }]);
    show();
    expect(rowTexts()).toEqual([
      expect.stringMatching(/^\+Xray/),
      expect.stringMatching(/^\+Gamma/),
      expect.stringMatching(/^~Alpha/),
      expect.stringMatching(/^−Delta/),
      expect.stringMatching(/^\+Alpha → Gamma/),
    ]);
  });

  it('shows the canvas name on a row whose canvas is not the shown one, as the breadcrumb names it', async () => {
    await setUp();
    show();
    expect(rowTexts()[4]).toBe('+Xray' + 'Inner canvas');
    expect(rowTexts()[0]).toBe('~Alpha');
    act(() => session.navigation.getState().openPath(['sub']));
    expect(rowTexts()[4]).toBe('+Xray');
    expect(rowTexts()[0]).toBe('~Alpha' + 'Root');
  });

  it('next chooses the first step, calls revealStep with it, and shows its why line and field changes', async () => {
    await setUp();
    session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'Renamed for clarity' }]);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Next change' }));
    expect(revealStep).toHaveBeenCalledTimes(1);
    expect(revealStep).toHaveBeenCalledWith(session, session.diff.getState().steps[0], INSET);
    expect(chosen()).toEqual(['true', 'false', 'false', 'false', 'false']);
    expect(rows()[0].textContent).toContain('Renamed for clarity');
    expect(rows()[0].textContent).toContain('displayName:');
    expect(rows()[0].textContent).toContain('Alfa');
    expect(rows()[1].textContent).not.toContain('Renamed for clarity');
    expect((screen.getByRole('button', { name: 'Previous change' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a click on a row chooses it', async () => {
    await setUp();
    show();
    fireEvent.click(rows()[2]);
    expect(chosen()).toEqual(['false', 'false', 'true', 'false', 'false']);
    expect(revealStep).toHaveBeenCalledWith(session, session.diff.getState().steps[2], INSET);
    expect((screen.getByRole('button', { name: 'Previous change' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('down and up move the chosen step, preventDefault, and keep focus in the list', async () => {
    await setUp();
    show();
    act(() => list().focus());
    const press = (key: string) => {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => {
        list().dispatchEvent(ev);
      });
      return ev;
    };
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(chosen()).toEqual(['true', 'false', 'false', 'false', 'false']);
    expect(press('ArrowDown').defaultPrevented).toBe(true);
    expect(chosen()).toEqual(['false', 'true', 'false', 'false', 'false']);
    expect(list().getAttribute('aria-activedescendant')).toBe(rows()[1].id);
    expect(press('ArrowUp').defaultPrevented).toBe(true);
    expect(chosen()).toEqual(['true', 'false', 'false', 'false', 'false']);
    expect(revealStep).toHaveBeenCalledTimes(3);
    expect(revealStep).toHaveBeenLastCalledWith(session, session.diff.getState().steps[0], INSET);
    expect(document.activeElement).toBe(list());
  });

  it('disables next at the last step', async () => {
    await setUp();
    show();
    fireEvent.click(rows()[4]);
    expect((screen.getByRole('button', { name: 'Next change' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous change' }));
    expect(chosen()).toEqual(['false', 'false', 'false', 'true', 'false']);
  });

  it('resets to no step when the steps change', async () => {
    await setUp();
    show();
    fireEvent.click(rows()[1]);
    expect(chosen()[1]).toBe('true');
    act(() => session.diff.getState().setChangeNotes([{ address: 'main:d', why: 'Dropped' }]));
    expect(chosen().every((c) => c === 'false')).toBe(true);
    expect(rowTexts()[0]).toMatch(/^−Delta/);
  });

  it('the first render after the notes change already shows no chosen row', async () => {
    await setUp();
    const chosenAtCommit: number[] = [];
    // Renders in the same commit as the list, and reads the DOM that commit left.
    function Probe() {
      useDiffStore((s) => s.changeNotes);
      useLayoutEffect(() => {
        chosenAtCommit.push(document.querySelectorAll('[role="option"][aria-selected="true"]').length);
      });
      return null;
    }
    show(<><ChangeList /><Probe /></>);
    fireEvent.click(rows()[1]);
    expect(chosen()[1]).toBe('true');
    chosenAtCommit.length = 0;
    act(() => session.diff.getState().setChangeNotes([{ address: 'main:d', why: 'Dropped' }]));
    expect(chosenAtCommit).toEqual([0]);
  });

  it('scrolls the chosen row into view by scrolling the list alone, never with scrollIntoView', async () => {
    await setUp();
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    show();
    // The list shows 100 px from y=100; each row is 40 px tall, where the list's scroll puts it.
    const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const at = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 200, x: 0, y: top, width: 200, height }) as DOMRect;
      if (this === list()) return at(100, 100);
      const i = rows().indexOf(this as HTMLElement);
      return i >= 0 ? at(100 + i * 40 - list().scrollTop, 40) : at(0, 0);
    });
    onTestFinished(() => {
      rects.mockRestore();
      scrollIntoView.mockRestore();
    });

    fireEvent.click(rows()[4]);
    expect(list().scrollTop).toBe(100);
    fireEvent.click(rows()[3]);
    expect(list().scrollTop).toBe(100);
    fireEvent.click(rows()[0]);
    expect(list().scrollTop).toBe(0);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('warns once listing notes that match no step', async () => {
    await setUp();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    session.diff.getState().setChangeNotes([{ address: 'main:ghost', why: 'x' }, { address: 'main:a', why: 'y' }]);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Next change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next change' }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0].join(' '))).toContain('main:ghost');
    expect(String(warn.mock.calls[0].join(' '))).not.toContain('main:a,');
    warn.mockRestore();
  });

  it('folds to a tab with the count, and unfolds from it', async () => {
    await setUp();
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Fold the change list' }));
    expect(screen.queryByRole('listbox')).toBeNull();
    const tab = screen.getByRole('button', { name: 'Show the change list' });
    expect(tab.textContent).toContain('5');
    fireEvent.click(tab);
    expect(rows()).toHaveLength(5);
  });

  it('measures the canvas it is drawn over: one not laid out yet (no width) shows the side list', async () => {
    await setUp();
    show(<ChangeList />, 0);
    expect(screen.getByTestId('change-list')).toBeTruthy();
    expect(screen.queryByTestId('change-bar')).toBeNull();
  });

  it("from 640 px shows the side list as before, and follows the canvas's width as the box resizes", async () => {
    await setUp();
    show(<ChangeList />, 640);
    expect(screen.getByTestId('change-list')).toBeTruthy();
    expect(screen.getByText('Changes (5)')).toBeTruthy();
    expect(rows()).toHaveLength(5);
    expect(screen.queryByTestId('change-bar')).toBeNull();
    resizeTo(639);
    expect(screen.queryByTestId('change-list')).toBeNull();
    expect(bar()).toBeTruthy();
    resizeTo(640);
    expect(screen.getByTestId('change-list')).toBeTruthy();
    expect(screen.queryByTestId('change-bar')).toBeNull();
  });

  it("asks the walk's fit, in the side list, to keep the step clear of the list's right edge", async () => {
    await setUp();
    show();
    layOut(screen.getByTestId('change-list'), { offsetLeft: 12, offsetWidth: 256 });
    fireEvent.click(button('Next change'));
    expect(revealStep).toHaveBeenLastCalledWith(session, session.diff.getState().steps[0], { left: 12 + 256 + 15 });
  });

  describe('in a canvas narrower than 640 px', () => {
    it('shows one bar instead of the side list, with no step chosen and the total counted', async () => {
      await setUp();
      show(<ChangeList />, 400);
      expect(screen.queryByTestId('change-list')).toBeNull();
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(within(bar()).getByText('– / 5')).toBeTruthy();
      expect(button('Previous change').disabled).toBe(true);
      expect(button('Next change').disabled).toBe(false);
      expect(button('All changes').getAttribute('aria-expanded')).toBe('false');
      expect(button('Fold the change list')).toBeTruthy();
      expect(revealStep).not.toHaveBeenCalled();
    });

    it('counts "– / 0" with previous, next and the full list off for an equal baseline', async () => {
      await setUp({ equal: true });
      show(<ChangeList />, 400);
      expect(within(bar()).getByText('– / 0')).toBeTruthy();
      expect(within(bar()).getByText('No changes')).toBeTruthy();
      expect(button('Previous change').disabled).toBe(true);
      expect(button('Next change').disabled).toBe(true);
      expect(button('All changes').disabled).toBe(true);
    });

    it('previous and next move the step, reveal it, and the bar counts and names it', async () => {
      await setUp();
      show(<ChangeList />, 400);
      fireEvent.click(button('Next change'));
      expect(within(bar()).getByText('1 / 5')).toBeTruthy();
      expect(bar().textContent).toContain('~Alpha');
      expect(revealStep).toHaveBeenLastCalledWith(session, session.diff.getState().steps[0], { top: 15 });
      fireEvent.click(button('Next change'));
      expect(within(bar()).getByText('2 / 5')).toBeTruthy();
      expect(bar().textContent).toContain('+Gamma');
      expect(revealStep).toHaveBeenLastCalledWith(session, session.diff.getState().steps[1], { top: 15 });
      fireEvent.click(button('Previous change'));
      expect(within(bar()).getByText('1 / 5')).toBeTruthy();
      expect(button('Previous change').disabled).toBe(true);
      expect(revealStep).toHaveBeenCalledTimes(3);
    });

    it("names a step's canvas when it is not the canvas shown, as the rows do, with each name in full as its title", async () => {
      await setUp();
      show(<ChangeList />, 400);
      for (let i = 0; i < 5; i++) fireEvent.click(button('Next change'));
      expect(within(bar()).getByText('5 / 5')).toBeTruthy();
      expect(button('Next change').disabled).toBe(true);
      expect(within(bar()).getByTitle('Xray').textContent).toBe('Xray');
      expect(within(bar()).getByTitle('Inner canvas').textContent).toBe('Inner canvas');
      act(() => session.navigation.getState().openPath(['sub']));
      expect(within(bar()).queryByTitle('Inner canvas')).toBeNull();
    });

    it("shows the chosen step's why line, clamped to two lines, and its field changes", async () => {
      await setUp();
      session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'Renamed for clarity' }]);
      show(<ChangeList />, 400);
      expect(bar().textContent).not.toContain('Renamed for clarity');
      fireEvent.click(button('Next change'));
      expect(within(bar()).getByText('Renamed for clarity').className).toContain('line-clamp-2');
      expect(bar().textContent).toContain('displayName:');
      expect(bar().textContent).toContain('Alfa');
    });

    it('☰ opens the full list as a sheet; choosing a row closes it, reveals the step and hands focus back to ☰', async () => {
      await setUp();
      show(<ChangeList />, 400);
      const all = button('All changes');
      fireEvent.click(all);
      expect(all.getAttribute('aria-expanded')).toBe('true');
      expect(rows()).toHaveLength(5);
      expect(chosen()).toEqual(['false', 'false', 'false', 'false', 'false']);
      expect(revealStep).not.toHaveBeenCalled();

      act(() => list().focus());
      fireEvent.click(rows()[2]);
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(all.getAttribute('aria-expanded')).toBe('false');
      expect(within(bar()).getByText('3 / 5')).toBeTruthy();
      expect(revealStep).toHaveBeenLastCalledWith(session, session.diff.getState().steps[2], { top: 15 });
      expect(document.activeElement).toBe(all);

      // ☰ toggles it.
      fireEvent.click(all);
      expect(chosen()).toEqual(['false', 'false', 'true', 'false', 'false']);
      fireEvent.click(all);
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('down and up in the sheet move the step and keep the sheet open, with focus in it', async () => {
      await setUp();
      show(<ChangeList />, 400);
      fireEvent.click(button('All changes'));
      act(() => list().focus());
      fireEvent.keyDown(list(), { key: 'ArrowDown' });
      fireEvent.keyDown(list(), { key: 'ArrowDown' });
      expect(chosen()).toEqual(['false', 'true', 'false', 'false', 'false']);
      expect(within(bar()).getByText('2 / 5')).toBeTruthy();
      fireEvent.keyDown(list(), { key: 'ArrowUp' });
      expect(chosen()).toEqual(['true', 'false', 'false', 'false', 'false']);
      expect(document.activeElement).toBe(list());
      expect(revealStep).toHaveBeenCalledTimes(3);
    });

    it("asks the walk's fit for a top inset below the bar, as the chosen step draws it", async () => {
      await setUp();
      session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'Renamed for clarity' }]);
      show(<ChangeList />, 400);
      // The bar grows by its second row once a step is chosen: the inset is measured with that row drawn.
      const el = bar();
      layOut(el, { offsetTop: 56, offsetHeight: () => (el.textContent?.includes('Renamed for clarity') ? 90 : 34) });
      fireEvent.click(button('Next change'));
      expect(revealStep).toHaveBeenLastCalledWith(session, session.diff.getState().steps[0], { top: 56 + 90 + 15 });
    });

    it('with the sheet open, asks for a top inset below the sheet', async () => {
      await setUp();
      show(<ChangeList />, 400);
      fireEvent.click(button('All changes'));
      layOut(screen.getByTestId('change-sheet'), { offsetTop: 96, offsetHeight: () => 200 });
      act(() => list().focus());
      fireEvent.keyDown(list(), { key: 'ArrowDown' });
      expect(revealStep).toHaveBeenLastCalledWith(session, session.diff.getState().steps[0], { top: 96 + 200 + 15 });
    });

    it('folds to the same tab as the side list, and the tab brings the bar back', async () => {
      await setUp();
      show(<ChangeList />, 400);
      fireEvent.click(button('All changes'));
      fireEvent.click(button('Fold the change list'));
      expect(screen.queryByTestId('change-bar')).toBeNull();
      expect(screen.queryByRole('listbox')).toBeNull();
      const tab = button('Show the change list');
      expect(tab.textContent).toBe('5');
      fireEvent.click(tab);
      expect(within(bar()).getByText('– / 5')).toBeTruthy();
      expect(button('All changes').getAttribute('aria-expanded')).toBe('false');
    });

    it('caps the bar, and the Key opened over the canvas stops 15 px below the bar at its cap', async () => {
      await setUp();
      withSheets();
      useUiStore.setState({ showCanvasKey: true });
      onTestFinished(() => useUiStore.setState({ showCanvasKey: false }));
      show(<><ChangeList /><CanvasKey /></>, 400);
      const barStyle = getComputedStyle(bar());
      const barBottom = pxAt(barStyle.marginTop) + pxAt(barStyle.maxHeight);
      const key = getComputedStyle(screen.getByTestId('canvas-key'));
      for (const height of [400, 600, 900]) {
        const keyTop = height - pxAt(key.bottom, height) - pxAt(key.maxHeight, height);
        expect(keyTop - barBottom).toBe(15);
      }
    });

    it("the Key opened over the canvas never runs past its right edge: beside the bar, folded, and beside the side list", async () => {
      await setUp();
      withSheets();
      useUiStore.setState({ showCanvasKey: true });
      onTestFinished(() => useUiStore.setState({ showCanvasKey: false }));
      show(<><ChangeList /><CanvasKey /></>, 300);
      const right = (width: number) => {
        const key = getComputedStyle(screen.getByTestId('canvas-key'));
        return pxAt(key.left, width) + pxAt(key.maxWidth, width);
      };
      expect(right(300)).toBe(300 - 15);
      fireEvent.click(button('Fold the change list'));
      expect(right(300)).toBe(300 - 15);
      fireEvent.click(button('Show the change list'));
      resizeTo(1000);
      expect(screen.getByTestId('change-list')).toBeTruthy();
      expect(right(1000)).toBe(1000 - 15);
    });

    it("stops the open sheet where the walk's fit still keeps its room below it: ↓ in a long list asks for an inset the fit keeps", async () => {
      await setUp();
      session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'Renamed for clarity' }]);
      show(<ChangeList />, 400, 600);
      // The bar grows by its second row with the first step; the sheet sits 6 px below it, and a long list fills it to
      // its cap.
      const el = bar();
      layOut(el, { offsetTop: 56, offsetHeight: () => (el.textContent?.includes('Renamed for clarity') ? 90 : 34) });
      fireEvent.click(button('All changes'));
      const sheet = screen.getByTestId('change-sheet');
      layOut(sheet, { offsetTop: () => el.offsetTop + el.offsetHeight + 6, offsetHeight: () => parseFloat(sheet.style.maxHeight) || 1000 });
      act(() => list().focus());

      fireEvent.keyDown(list(), { key: 'ArrowDown' });
      const top = vi.mocked(revealStep).mock.lastCall![2]!.top!;
      expect(600 - top).toBeGreaterThanOrEqual(minRoomPx(600));
      expect(parseFloat(sheet.style.maxHeight)).toBeGreaterThan(0);
      expect(parseFloat(sheet.style.maxHeight)).toBeLessThanOrEqual(0.55 * 600);
    });

    it('a resize past 640 px closes the sheet: narrowed again, the bar shows it closed', async () => {
      await setUp();
      show(<ChangeList />, 400);
      fireEvent.click(button('All changes'));
      resizeTo(1000);
      resizeTo(400);
      expect(screen.queryByTestId('change-sheet')).toBeNull();
      expect(button('All changes').getAttribute('aria-expanded')).toBe('false');
    });

    it('closes the sheet when the walk is left with nothing to list, and ☰ off says so', async () => {
      await setUp();
      show(<ChangeList />, 400);
      fireEvent.click(button('All changes'));
      act(() => session.diff.setState({ steps: [] }));
      expect(screen.queryByTestId('change-sheet')).toBeNull();
      expect(button('All changes').disabled).toBe(true);
      expect(button('All changes').getAttribute('aria-expanded')).toBe('false');
    });

    it('draws the chosen step before it is revealed, so the inset is measured with its second row; the side list draws it once', async () => {
      await setUp();
      let countAtReveal = '';
      vi.mocked(revealStep).mockImplementationOnce(() => {
        countAtReveal = within(bar()).getByText(/ \/ 5$/).textContent ?? '';
      });
      show(<ChangeList />, 400);
      fireEvent.click(button('Next change'));
      expect(countAtReveal).toBe('1 / 5');

      cleanup();
      let chosenAtReveal: (string | null)[] = [];
      vi.mocked(revealStep).mockImplementationOnce(() => {
        chosenAtReveal = chosen();
      });
      show();
      fireEvent.click(button('Next change'));
      // In one render with what the step changes: the side list's inset doesn't depend on the row drawn.
      expect(chosenAtReveal).toEqual(['false', 'false', 'false', 'false', 'false']);
      expect(chosen()[0]).toBe('true');
    });

    describe('a resize across 640 px keeps focus in the walk', () => {
      it('on the same control in the other layout', async () => {
        await setUp();
        show();
        act(() => button('Next change').focus());
        resizeTo(400);
        expect(document.activeElement).toBe(button('Next change'));
        expect(bar().contains(document.activeElement)).toBe(true);
        resizeTo(1000);
        expect(document.activeElement).toBe(button('Next change'));
        expect(screen.getByTestId('change-list').contains(document.activeElement)).toBe(true);
      });

      it("from the side list's listbox on ☰, and from ☰ or the sheet's listbox on the side list's", async () => {
        await setUp();
        show();
        act(() => list().focus());
        resizeTo(400);
        expect(document.activeElement).toBe(button('All changes'));
        resizeTo(1000);
        expect(document.activeElement).toBe(list());
        resizeTo(400);
        fireEvent.click(button('All changes'));
        act(() => list().focus());
        resizeTo(1000);
        expect(document.activeElement).toBe(list());
        expect(screen.getByTestId('change-list').contains(list())).toBe(true);
      });

      it('only for a resize that crosses 640 px: one that did not leaves nothing to pull focus from the page later', async () => {
        await setUp();
        show();
        act(() => button('Next change').focus());
        resizeTo(1000);
        act(() => (document.activeElement as HTMLElement).blur());
        expect(document.activeElement).toBe(document.body);
        // The canvas narrows, and a render reads the new width before the box's observer reports it.
        areaWidth = 400;
        act(() => session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'x' }]));
        expect(bar()).toBeTruthy();
        expect(document.activeElement).toBe(document.body);
      });

      it('from a control of the walk without a name, on ▶', async () => {
        await setUp();
        session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'Renamed for clarity' }]);
        show(<ChangeList />, 400);
        fireEvent.click(button('Next change'));
        // The bar's second row scrolls on its own: a browser makes a scroller focusable when it overflows.
        const scroller = within(bar()).getByText('Renamed for clarity').parentElement!;
        scroller.tabIndex = -1;
        act(() => scroller.focus());
        resizeTo(1000);
        expect(document.activeElement).toBe(button('Next change'));
      });

      it('and leaves focus that was elsewhere where it is', async () => {
        await setUp();
        const outside = document.body.appendChild(document.createElement('button'));
        onTestFinished(() => outside.remove());
        show();
        act(() => outside.focus());
        resizeTo(400);
        expect(document.activeElement).toBe(outside);
      });
    });

    it("the bar's second row scrolls on its own within the bar's cap", async () => {
      await setUp();
      session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'Renamed for clarity' }]);
      show(<ChangeList />, 400);
      fireEvent.click(button('Next change'));
      const second = within(bar()).getByText('Renamed for clarity').parentElement!;
      expect(bar().className).toContain('flex-col');
      expect(second.className).toContain('min-h-0');
      expect(second.className).toContain('overflow-y-auto');
    });

    describe('Escape', () => {
      const pressEscape = (el: Element) => {
        const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true });
        act(() => {
          el.dispatchEvent(e);
        });
        return e;
      };
      const initialUi = useUiStore.getState();
      afterEach(() => useUiStore.setState(initialUi, true));

      it('closes the sheet, marks the key handled, and hands focus back to ☰', async () => {
        await setUp();
        show(<ChangeList />, 400);
        fireEvent.click(button('All changes'));
        act(() => list().focus());
        const e = pressEscape(list());
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(button('All changes').getAttribute('aria-expanded')).toBe('false');
        expect(e.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(button('All changes'));
        expect(bar()).toBeTruthy();
      });

      it('is left as it is while the sheet is closed', async () => {
        await setUp();
        show(<ChangeList />, 400);
        const all = button('All changes');
        act(() => all.focus());
        expect(pressEscape(all).defaultPrevented).toBe(false);
        fireEvent.click(all);
        fireEvent.click(all);
        expect(pressEscape(all).defaultPrevented).toBe(false);
      });

      it('closes only the topmost layer: the Key opened over the open sheet goes first', async () => {
        await setUp();
        show(<><ChangeList /><CanvasKey /></>, 400);
        fireEvent.click(button('All changes'));
        act(() => useUiStore.setState({ showCanvasKey: true }));
        const all = button('All changes');
        act(() => all.focus());
        pressEscape(all);
        expect(useUiStore.getState().showCanvasKey).toBe(false);
        expect(screen.getByRole('listbox')).toBeTruthy();
        pressEscape(all);
        expect(screen.queryByRole('listbox')).toBeNull();
      });

      it("with focus in the sheet's listbox and the Key opened over the sheet, closes the Key first, then the sheet", async () => {
        await setUp();
        show(<><ChangeList /><CanvasKey /></>, 400);
        fireEvent.click(button('All changes'));
        act(() => useUiStore.setState({ showCanvasKey: true }));
        act(() => list().focus());
        expect(pressEscape(list()).defaultPrevented).toBe(true);
        expect(useUiStore.getState().showCanvasKey).toBe(false);
        expect(screen.getByRole('listbox')).toBeTruthy();
        expect(pressEscape(list()).defaultPrevented).toBe(true);
        expect(screen.queryByRole('listbox')).toBeNull();
      });

      it('from a checkbox outside the sheet, closes the sheet: a checkbox has no Escape of its own', async () => {
        await setUp();
        show(<ChangeList />, 400);
        fireEvent.click(button('All changes'));
        const checkbox = document.body.appendChild(document.createElement('button'));
        checkbox.setAttribute('role', 'checkbox');
        onTestFinished(() => checkbox.remove());
        act(() => checkbox.focus());
        expect(pressEscape(checkbox).defaultPrevented).toBe(true);
        expect(screen.queryByRole('listbox')).toBeNull();
      });

      it('from a checkbox in the details panel over the open sheet, closes the panel and leaves the sheet open', async () => {
        await setUp();
        useUiStore.setState({ rightPanelOverlay: true, rightOverlayOpen: true, rightPanelMode: 'details', rightPanelCollapsed: false });
        show(<><ChangeList /><RightPanelOverlay /></>, 400);
        fireEvent.click(button('All changes'));
        const checkbox = screen.getByTestId('details-overlay').appendChild(document.createElement('button'));
        checkbox.setAttribute('role', 'checkbox');
        act(() => checkbox.focus());
        expect(pressEscape(checkbox).defaultPrevented).toBe(true);
        expect(screen.queryByTestId('details-overlay')).toBeNull();
        expect(screen.getByRole('listbox')).toBeTruthy();
      });

      it('in an embed, closes the sheet and never reaches the host page', async () => {
        await setUp();
        const embed = mountEmbedGuest();
        Object.defineProperty(embed.app, 'offsetWidth', { configurable: true, get: () => 400 });
        renderInGuest(<ChangeList />, { session, guest: embed });
        const heard: string[] = [];
        const hostListener = (e: KeyboardEvent) => heard.push(e.key);
        document.addEventListener('keydown', hostListener);
        onTestFinished(() => document.removeEventListener('keydown', hostListener));
        fireEvent.click(within(embed.box).getByRole('button', { name: 'All changes' }));
        const sheetList = within(embed.box).getByRole('listbox', { name: 'Changes' });
        act(() => sheetList.focus());
        pressEscape(sheetList);
        expect(within(embed.box).queryByRole('listbox')).toBeNull();
        expect(heard).toEqual([]);
      });
    });
  });
});
