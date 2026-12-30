import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import type { Canvas } from '@/types';
import type { Session } from '@/session';
import { ChangeList } from '@/components/canvas/ChangeList';
import { revealStep } from '@/lib/revealStep';
import { useDiffStore } from '@/store/diffStore';
import { makeCanvas, makeNode, makeRefNode, makeEdge } from '../../../core/graph/helpers';
import { createTestSession, openInSession, renderInSession } from '../../../helpers/session';

vi.mock('@/lib/revealStep', () => ({ revealStep: vi.fn() }));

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

beforeEach(() => {
  vi.mocked(revealStep).mockClear();
  session = createTestSession();
});

describe('ChangeList', () => {
  it('renders nothing without a handed baseline', async () => {
    await setUp({ handed: false });
    const { container } = renderInSession(<ChangeList />, session);
    expect(container.innerHTML).toBe('');
  });

  it('shows "Changes (0)" and "No changes" with previous and next disabled for an equal baseline', async () => {
    await setUp({ equal: true });
    renderInSession(<ChangeList />, session);
    expect(screen.getByText('Changes (0)')).toBeTruthy();
    expect(screen.getByText('No changes')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Previous change' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next change' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens with the count, no row chosen, and previous disabled', async () => {
    await setUp();
    renderInSession(<ChangeList />, session);
    expect(screen.getByText('Changes (5)')).toBeTruthy();
    expect(chosen()).toEqual(['false', 'false', 'false', 'false', 'false']);
    expect((screen.getByRole('button', { name: 'Previous change' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Next change' }) as HTMLButtonElement).disabled).toBe(false);
    expect(revealStep).not.toHaveBeenCalled();
  });

  it("lists rows in the notes' order, then the rest in the default order", async () => {
    await setUp();
    session.diff.getState().setChangeNotes([{ address: 'sub:x', why: 'Needed' }, { address: 'main:c', why: 'New' }]);
    renderInSession(<ChangeList />, session);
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
    renderInSession(<ChangeList />, session);
    expect(rowTexts()[4]).toBe('+Xray' + 'Inner canvas');
    expect(rowTexts()[0]).toBe('~Alpha');
    act(() => session.navigation.getState().openPath(['sub']));
    expect(rowTexts()[4]).toBe('+Xray');
    expect(rowTexts()[0]).toBe('~Alpha' + 'Root');
  });

  it('next chooses the first step, calls revealStep with it, and shows its why line and field changes', async () => {
    await setUp();
    session.diff.getState().setChangeNotes([{ address: 'main:a', why: 'Renamed for clarity' }]);
    renderInSession(<ChangeList />, session);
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
    renderInSession(<ChangeList />, session);
    fireEvent.click(rows()[2]);
    expect(chosen()).toEqual(['false', 'false', 'true', 'false', 'false']);
    expect(revealStep).toHaveBeenCalledWith(session, session.diff.getState().steps[2], INSET);
    expect((screen.getByRole('button', { name: 'Previous change' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('down and up move the chosen step, preventDefault, and keep focus in the list', async () => {
    await setUp();
    renderInSession(<ChangeList />, session);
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
    renderInSession(<ChangeList />, session);
    fireEvent.click(rows()[4]);
    expect((screen.getByRole('button', { name: 'Next change' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous change' }));
    expect(chosen()).toEqual(['false', 'false', 'false', 'true', 'false']);
  });

  it('resets to no step when the steps change', async () => {
    await setUp();
    renderInSession(<ChangeList />, session);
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
    renderInSession(<><ChangeList /><Probe /></>, session);
    fireEvent.click(rows()[1]);
    expect(chosen()[1]).toBe('true');
    chosenAtCommit.length = 0;
    act(() => session.diff.getState().setChangeNotes([{ address: 'main:d', why: 'Dropped' }]));
    expect(chosenAtCommit).toEqual([0]);
  });

  it('scrolls the chosen row into view by scrolling the list alone, never with scrollIntoView', async () => {
    await setUp();
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    renderInSession(<ChangeList />, session);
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
    renderInSession(<ChangeList />, session);
    fireEvent.click(screen.getByRole('button', { name: 'Next change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next change' }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0].join(' '))).toContain('main:ghost');
    expect(String(warn.mock.calls[0].join(' '))).not.toContain('main:a,');
    warn.mockRestore();
  });

  it('folds to a tab with the count, and unfolds from it', async () => {
    await setUp();
    renderInSession(<ChangeList />, session);
    fireEvent.click(screen.getByRole('button', { name: 'Fold the change list' }));
    expect(screen.queryByRole('listbox')).toBeNull();
    const tab = screen.getByRole('button', { name: 'Show the change list' });
    expect(tab.textContent).toContain('5');
    fireEvent.click(tab);
    expect(rows()).toHaveLength(5);
  });
});
