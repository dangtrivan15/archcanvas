import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { useSession, type Session } from '@/session';
import { useDiffStore } from '@/store/diffStore';
import { ROOT_DISPLAY_NAME, useNavigationStore } from '@/store/navigationStore';
import { stepAddress } from '@/store/addresses';
import { viewOf } from '@/store/combinedCanvas';
import { withNotes, type ChangeNote, type DiffStep, type NotedStep } from '@/core/diff/steps';
import { edgeLabelOf } from '@/core/overlay/address';
import { minRoomPx, revealStep, type RevealInset } from '@/lib/revealStep';
import { PropertyDiffLine } from '@/components/nodes/DiffTooltip';
import { deepActiveElement, useGuest, usesEscape } from '@/guest';
import { isFocusLost } from '@/guest/dom';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { Canvas } from '@/types';

const MARKS = { added: '+', removed: '−', modified: '~' } as const;
const MARK_COLORS = {
  added: 'text-success-foreground',
  removed: 'text-destructive',
  modified: 'text-warning-foreground',
} as const;

/** The room the walk's fit keeps between the list and the element it centres: the gap the list keeps above the canvas's controls. */
const FIT_GAP_PX = 15;

/**
 * Below this width of the canvas it is drawn over, the list is one bar across the canvas's top instead of a list
 * beside it: the side list's 16rem, its margins and the fit's gap would leave too little of a narrower canvas to
 * centre a step in.
 */
const COMPACT_BELOW_PX = 640;

/** The open sheet's height at most, as a share of the canvas's. */
const SHEET_SHARE = 0.55;

/** The open sheet's height at least: one row, with its list's padding and the sheet's border. */
const SHEET_MIN_PX = 34;

/** A control of the bar and the one that stands for it in the side list, and back: both open every change. */
const COUNTERPART: Record<string, string> = { 'All changes': 'Changes', Changes: 'All changes' };

interface Row extends NotedStep {
  name: string;
  canvas: string;
}

const NO_ROWS: { rows: Row[]; skipped: readonly ChangeNote[] } = { rows: [], skipped: [] };

/** A step chosen in the list, with the steps and notes it was chosen among: new ones start the walk over. */
interface Chosen {
  steps: readonly DiffStep[];
  notes: readonly ChangeNote[];
  index: number;
}

/** What a canvas shows, as the step sees it: a removed element lives only in the baseline. */
function canvasOf(session: Session, step: DiffStep): Canvas | undefined {
  const { baseCanvases, currentCanvases } = session.diff.getState();
  if (step.status === 'removed') return baseCanvases.get(step.canvasId);
  return viewOf(session, step.canvasId) ?? currentCanvases.get(step.canvasId);
}

/** A canvas's name as the breadcrumb gives it: the root's own name, else the canvas's display name, else its id. */
function canvasName(session: Session, canvasId: string): string {
  if (canvasId === ROOT_CANVAS_KEY) return ROOT_DISPLAY_NAME;
  const { baseCanvases, currentCanvases } = session.diff.getState();
  const canvas = viewOf(session, canvasId) ?? currentCanvases.get(canvasId) ?? baseCanvases.get(canvasId);
  return canvas?.displayName ?? canvasId;
}

/** A row's name: a node's display name or id, a ref node's canvas name, an edge as its ends' names. */
function stepName(session: Session, step: DiffStep): string {
  const nodes = canvasOf(session, step)?.nodes ?? [];
  const nameOf = (id: string): string | undefined => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return undefined;
    if ('ref' in node && typeof node.ref === 'string') return canvasName(session, node.id);
    return ('displayName' in node && node.displayName) || node.id;
  };
  if (step.kind === 'node') return nameOf(step.nodeId) ?? step.nodeId;
  const { from, to } = step.edge;
  const fromName = nameOf(from.node);
  const toName = nameOf(to.node);
  return fromName && toName ? `${fromName} → ${toName}` : edgeLabelOf(from, to);
}

/**
 * The width of `area`, the canvas the list is drawn over, kept current as the box resizes. 0 while there is none
 * yet, or it is not laid out (in a host element that is hidden). `onResize` runs at each resize, before the list is
 * drawn for the new size.
 */
function useWidthOf(area: HTMLElement | null, onResize: () => void): number {
  const subscribe = useCallback((onChange: () => void) => {
    if (!area) return () => {};
    const observer = new ResizeObserver(() => {
      onResize();
      onChange();
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [area, onResize]);
  return useSyncExternalStore(subscribe, () => area?.offsetWidth ?? 0);
}

/**
 * The walk's list of every change in a handed baseline's diff, over the canvas's left edge. Choosing a
 * step (the buttons, a row, or the arrow keys) opens its canvas and centres it clear of the list. It is
 * a listbox, so the canvas's bare shortcuts stay off while it has focus, and focus stays in it after a
 * choice.
 *
 * Over a canvas narrower than COMPACT_BELOW_PX it is one bar under the breadcrumb row instead: the step
 * buttons, the count, the chosen change with its why line and field changes, and ☰, which opens the
 * same listbox as a sheet below the bar. A row chosen in the sheet closes it. The step is centred below
 * the bar.
 */
export function ChangeList() {
  const session = useSession();
  const enabled = useDiffStore((s) => s.enabled);
  const handed = useDiffStore((s) => s.handed);
  const steps = useDiffStore((s) => s.steps);
  const changeNotes = useDiffStore((s) => s.changeNotes);
  const baseCanvases = useDiffStore((s) => s.baseCanvases);
  const currentCanvases = useDiffStore((s) => s.currentCanvases);
  const shownCanvasId = useNavigationStore((s) => s.currentCanvasId);
  const [chosenAt, setChosenAt] = useState<Chosen | null>(null);
  const [folded, setFolded] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The element the list renders in is the canvas it is drawn over, whichever of its forms it shows. Kept from the
  // first commit that draws one, before the browser paints: a narrow canvas never shows the side list first.
  const [area, setArea] = useState<HTMLElement | null>(null);
  // The form shown now, whichever it is.
  const rootRef = useRef<HTMLElement | null>(null);
  const placed = useCallback((el: HTMLElement | null) => {
    if (!el?.parentElement) return;
    rootRef.current = el;
    setArea(el.parentElement);
  }, []);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const placePanel = useCallback((el: HTMLDivElement | null) => {
    panelRef.current = el;
    placed(el);
  }, [placed]);
  const barRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const allRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const idBase = useId();
  const guest = useGuest();

  /**
   * The open sheet's height: at most SHEET_SHARE of the canvas, and never so tall that the walk's fit, keeping clear of
   * it, would have too little canvas left below it (minRoomPx): a step chosen with ↑/↓ in the sheet is centred below
   * the sheet, never under it. On a canvas too short for that and one row, it keeps one row (SHEET_MIN_PX). Set on the
   * element as it is laid out, after the bar has drawn the chosen step, and again as the box resizes.
   */
  const capSheet = useCallback(() => {
    const sheet = sheetRef.current;
    const canvas = rootRef.current?.parentElement;
    if (!sheet || !canvas) return;
    const height = canvas.offsetHeight;
    const room = height - sheet.offsetTop - FIT_GAP_PX - minRoomPx(height);
    sheet.style.maxHeight = `${Math.max(SHEET_MIN_PX, Math.floor(Math.min(height * SHEET_SHARE, room)))}px`;
  }, []);
  useLayoutEffect(capSheet);

  // The walk's control that had focus as the box resized across COMPACT_BELOW_PX, by its name ('' for one without):
  // the resize draws the other form, and focus goes to the same control there. Only a resize that crosses leaves one,
  // so a name can't outlive its resize and pull focus from the page at a later redraw.
  const focusAtResize = useRef<string | null>(null);
  // The form drawn now, as of the last commit.
  const compactDrawn = useRef(false);
  const onResize = useCallback(() => {
    const width = rootRef.current?.parentElement?.offsetWidth ?? 0;
    const crosses = (width > 0 && width < COMPACT_BELOW_PX) !== compactDrawn.current;
    const focused = deepActiveElement();
    const inWalk = !!focused && !!rootRef.current?.contains(focused);
    focusAtResize.current = crosses && inWalk ? (focused.getAttribute('aria-label') ?? '') : null;
    capSheet();
  }, [capSheet]);
  const width = useWidthOf(area, onResize);
  const compact = width > 0 && width < COMPACT_BELOW_PX;

  // The control of the other form that stands for the one focus was on (COUNTERPART), else ▶, rather than let focus
  // fall to the page. Focus elsewhere stays where it is.
  useLayoutEffect(() => {
    compactDrawn.current = compact;
    const label = focusAtResize.current;
    focusAtResize.current = null;
    const root = rootRef.current;
    if (label === null || !root || !isFocusLost(deepActiveElement(), root)) return;
    const find = (name: string | undefined) => (name ? root.querySelector<HTMLElement>(`[aria-label="${name}"]`) : null);
    (find(label) ?? find(COUNTERPART[label]) ?? find('Next change'))?.focus({ preventScroll: true });
  }, [compact]);

  const listShown = !compact || sheetOpen;
  const shown = enabled && handed !== null;
  // Read in this render: a choice made among other steps or notes is no choice, from the first render that has them.
  const chosen = chosenAt && chosenAt.steps === steps && chosenAt.notes === changeNotes ? chosenAt.index : null;

  // Only a diff against a handed baseline has a walk: until it is shown, and on the website, nothing is matched.
  const { rows, skipped } = useMemo(() => {
    if (!shown) return NO_ROWS;
    const { steps: noted, skipped } = withNotes(steps, changeNotes, (s) => stepAddress(session, s));
    const rows = noted.map((n): Row => ({
      ...n,
      name: stepName(session, n.step),
      canvas: canvasName(session, n.step.canvasId),
    }));
    return { rows, skipped };
    // The canvases are inputs of the names, though only read through the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, session, steps, changeNotes, baseCanvases, currentCanvases]);

  // The sheet belongs to the bar and to the rows it lists: a canvas grown past the bar, or a walk left with nothing to
  // list, closes it, and it stays closed when the bar or the rows come back.
  if (sheetOpen && (!compact || rows.length === 0)) setSheetOpen(false);

  // Once per list of unmatched addresses: a recompute that skips the same notes again says nothing new.
  const unmatched = skipped.map((n) => n.address).join(', ');
  useEffect(() => {
    if (unmatched) console.warn(`[ChangeList] Change notes match no change: ${unmatched}`);
  }, [unmatched]);

  // The chosen row, drawn open with its why line, brought into the list's view by the nearest edge, and again when
  // the list is drawn anew (the sheet opening). Only the list scrolls: scrollIntoView would scroll every scrollable
  // ancestor too, the host page among them. Found within the list: the box draws in a shadow root, which the
  // document's own lookups don't reach.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = chosenAt === null || !listShown ? null : list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !row) return;
    const box = list.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.top < box.top) list.scrollTop -= box.top - at.top;
    // A row taller than the list shows its top.
    else if (at.bottom > box.bottom) list.scrollTop += Math.min(at.bottom - box.bottom, at.top - box.top);
  }, [chosenAt, listShown]);

  // While the sheet is open, Escape closes it as one of the box's layers (guest keys): only while it is the topmost,
  // and never also as the canvas's own Escape or the host page's. Focus in the sheet goes back to ☰, which opened it.
  // A field that has an Escape of its own keeps it (usesEscape), as it does from the Key.
  const sheetShown = shown && !folded && compact && sheetOpen;
  useEffect(() => {
    if (!sheetShown) return;
    return guest.keys.pushEscape('panel', () => {
      const focused = deepActiveElement();
      if (usesEscape(focused)) return false;
      if (focused && sheetRef.current?.contains(focused)) allRef.current?.focus({ preventScroll: true });
      setSheetOpen(false);
      return true;
    });
  }, [sheetShown, guest]);

  if (!shown) return null;

  const last = rows.length - 1;
  const rowId = (i: number) => `${idBase}-row-${i}`;
  const sheetId = `${idBase}-sheet`;
  /**
   * What the walk's fit keeps the step clear of, measured as the list is drawn now: the bar, or the sheet while it is
   * open, along the canvas's top; the side list along its left. The column the bar and the sheet sit in starts at the
   * canvas's top edge, and the side list is placed on the canvas itself, so their offsets are the canvas's.
   */
  const coverInset = (): RevealInset => {
    if (compact) {
      const cover = sheetRef.current ?? barRef.current;
      return { top: (cover ? cover.offsetTop + cover.offsetHeight : 0) + FIT_GAP_PX };
    }
    const panel = panelRef.current;
    return { left: (panel ? panel.offsetLeft + panel.offsetWidth : 0) + FIT_GAP_PX };
  };
  /** Chooses row `i`; `fromSheet`, a row chosen in the sheet, closes the sheet and hands focus to ☰, which opened it. */
  const choose = (i: number, fromSheet = false) => {
    const pick = () => {
      setChosenAt({ steps, notes: changeNotes, index: i });
      if (fromSheet) setSheetOpen(false);
    };
    // In the bar, drawn with the step chosen before the inset is measured: the bar's second row is the step's own, and
    // the open sheet is capped below it. The side list's inset doesn't change with the step: one render draws the
    // choice with what the step changes.
    if (compact) flushSync(pick);
    else pick();
    revealStep(session, rows[i].step, coverInset());
    if (fromSheet) allRef.current?.focus({ preventScroll: true });
  };
  const move = (delta: 1 | -1) => {
    const next = chosen === null ? (delta === 1 ? 0 : -1) : chosen + delta;
    if (next >= 0 && next <= last) choose(next);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    // Stops the key before it scrolls the list or reaches the host page.
    e.preventDefault();
    move(e.key === 'ArrowDown' ? 1 : -1);
  };
  const fold = () => {
    setFolded(true);
    setSheetOpen(false);
  };

  if (folded) {
    return (
      <button
        ref={placed}
        data-testid="change-list-tab"
        aria-label="Show the change list"
        onClick={() => setFolded(false)}
        className="absolute left-3 top-14 z-20 flex h-7 min-w-7 items-center justify-center rounded-lg border border-border bg-popover/95 px-1.5 text-xs font-medium text-popover-foreground shadow-lg backdrop-blur-sm hover:bg-accent"
      >
        {rows.length}
      </button>
    );
  }

  const navButton = 'rounded px-1.5 py-0.5 text-muted-foreground transition-colors enabled:hover:bg-accent enabled:hover:text-accent-foreground disabled:opacity-40';
  const previous = (
    <button aria-label="Previous change" className={navButton} disabled={chosen === null || chosen <= 0} onClick={() => move(-1)}>
      ◀
    </button>
  );
  const next = (
    <button aria-label="Next change" className={navButton} disabled={rows.length === 0 || chosen === last} onClick={() => move(1)}>
      ▶
    </button>
  );
  const foldButton = (
    <button aria-label="Fold the change list" className={navButton} onClick={fold}>
      ✕
    </button>
  );
  const mark = (step: DiffStep) => <span className={`shrink-0 font-mono ${MARK_COLORS[step.status]}`}>{MARKS[step.status]}</span>;
  const canvasTag = (step: DiffStep, canvas: string) =>
    step.canvasId !== shownCanvasId && (
      <span className="ml-auto max-w-[40%] shrink-0 truncate text-[10px] text-muted-foreground" title={canvas}>{canvas}</span>
    );
  const details = ({ step, why }: Row) => (
    <>
      {why && <p className={compact ? 'line-clamp-2 text-muted-foreground' : 'mt-1 text-muted-foreground'}>{why}</p>}
      {step.properties.map((prop) => <PropertyDiffLine key={prop.key} prop={prop} />)}
    </>
  );
  const list =
    rows.length === 0 ? (
      <p className="px-3 py-2 text-muted-foreground">No changes</p>
    ) : (
      <div
        ref={listRef}
        role="listbox"
        aria-label="Changes"
        tabIndex={0}
        aria-activedescendant={chosen === null ? undefined : rowId(chosen)}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto p-1 outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {rows.map((row, i) => (
          <div
            key={i}
            id={rowId(i)}
            role="option"
            aria-selected={chosen === i}
            onClick={() => choose(i, compact)}
            className={`cursor-pointer rounded px-2 py-1 ${chosen === i ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'}`}
          >
            <div className="flex items-baseline gap-1.5">
              {mark(row.step)}
              <span className="truncate" title={row.name}>{row.name}</span>
              {canvasTag(row.step, row.canvas)}
            </div>
            {/* In the bar, the chosen step's details are the bar's own second row. */}
            {chosen === i && !compact && details(row)}
          </div>
        ))}
      </div>
    );

  if (compact) {
    const current = chosen === null ? null : rows[chosen];
    return (
      // Placed by ChangeList.css: a column over the canvas that passes the pointer through, with the bar at the top.
      <div ref={placed} className="change-bar absolute z-20 flex flex-col gap-1.5 text-xs">
        <div
          ref={barRef}
          data-testid="change-bar"
          className="change-bar-main flex flex-col rounded-lg border border-border bg-popover/95 shadow-lg backdrop-blur-sm"
        >
          <div className="flex flex-none items-center gap-1 px-1.5 py-1">
            {previous}
            <span className="shrink-0 tabular-nums text-muted-foreground">{`${chosen === null ? '–' : chosen + 1} / ${rows.length}`}</span>
            {next}
            <div className="flex min-w-0 flex-1 items-baseline gap-1.5 px-1">
              {current ? (
                <>
                  {mark(current.step)}
                  <span className="truncate font-medium text-popover-foreground" title={current.name}>{current.name}</span>
                  {canvasTag(current.step, current.canvas)}
                </>
              ) : (
                <span className="truncate text-muted-foreground">{rows.length === 0 ? 'No changes' : 'Changes'}</span>
              )}
            </div>
            <button
              ref={allRef}
              aria-label="All changes"
              aria-expanded={sheetOpen}
              aria-controls={sheetOpen ? sheetId : undefined}
              className={`${navButton} ${sheetOpen ? 'bg-accent text-accent-foreground' : ''}`}
              disabled={rows.length === 0}
              onClick={() => setSheetOpen((open) => !open)}
            >
              ☰
            </button>
            {foldButton}
          </div>
          {current && (current.why || current.step.properties.length > 0) && (
            // Takes what the bar's cap (ChangeList.css) leaves below the first row, and scrolls on its own past that.
            <div className="min-h-0 overflow-y-auto border-t border-border px-2.5 py-1.5">{details(current)}</div>
          )}
        </div>
        {sheetOpen && (
          <div
            ref={sheetRef}
            id={sheetId}
            data-testid="change-sheet"
            className="change-bar-sheet flex flex-col rounded-lg border border-border bg-popover/95 shadow-lg backdrop-blur-sm"
          >
            {list}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={placePanel}
      data-testid="change-list"
      // Placed by ChangeList.css: clear of the canvas's controls, and the Key moves aside for it.
      className="change-list absolute z-20 flex flex-col rounded-lg border border-border bg-popover/95 text-xs shadow-lg backdrop-blur-sm"
    >
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <span className="mr-auto font-medium text-popover-foreground">{`Changes (${rows.length})`}</span>
        {previous}
        {next}
        {foldButton}
      </div>
      {list}
    </div>
  );
}
