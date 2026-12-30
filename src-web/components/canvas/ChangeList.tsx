import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useSession, type Session } from '@/session';
import { useDiffStore } from '@/store/diffStore';
import { ROOT_DISPLAY_NAME, useNavigationStore } from '@/store/navigationStore';
import { stepAddress } from '@/store/addresses';
import { viewOf } from '@/store/combinedCanvas';
import { withNotes, type ChangeNote, type DiffStep, type NotedStep } from '@/core/diff/steps';
import { edgeLabelOf } from '@/core/overlay/address';
import { revealStep } from '@/lib/revealStep';
import { PropertyDiffLine } from '@/components/nodes/DiffTooltip';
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
 * The walk's list of every change in a handed baseline's diff, over the canvas's left edge. Choosing a
 * step (the buttons, a row, or the arrow keys) opens its canvas and centres it clear of the list. It is
 * a listbox, so the canvas's bare shortcuts stay off while it has focus, and focus stays in it after a
 * choice.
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
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const idBase = useId();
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

  // Once per list of unmatched addresses: a recompute that skips the same notes again says nothing new.
  const unmatched = skipped.map((n) => n.address).join(', ');
  useEffect(() => {
    if (unmatched) console.warn(`[ChangeList] Change notes match no change: ${unmatched}`);
  }, [unmatched]);

  // The chosen row, drawn open with its why line, brought into the list's view by the nearest edge. Only the list
  // scrolls: scrollIntoView would scroll every scrollable ancestor too, the host page among them. Found within the
  // list: the box draws in a shadow root, which the document's own lookups don't reach.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = chosenAt === null ? null : list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !row) return;
    const shown = list.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.top < shown.top) list.scrollTop -= shown.top - at.top;
    // A row taller than the list shows its top.
    else if (at.bottom > shown.bottom) list.scrollTop += Math.min(at.bottom - shown.bottom, at.top - shown.top);
  }, [chosenAt]);

  if (!shown) return null;

  const last = rows.length - 1;
  const rowId = (i: number) => `${idBase}-row-${i}`;
  const choose = (i: number) => {
    setChosenAt({ steps, notes: changeNotes, index: i });
    const panel = panelRef.current;
    revealStep(session, rows[i].step, { left: (panel ? panel.offsetLeft + panel.offsetWidth : 0) + FIT_GAP_PX });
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

  if (folded) {
    return (
      <button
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
  return (
    <div
      ref={panelRef}
      data-testid="change-list"
      // Placed by ChangeList.css: clear of the canvas's controls, and the Key moves aside for it.
      className="change-list absolute z-20 flex flex-col rounded-lg border border-border bg-popover/95 text-xs shadow-lg backdrop-blur-sm"
    >
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
        <span className="mr-auto font-medium text-popover-foreground">{`Changes (${rows.length})`}</span>
        <button aria-label="Previous change" className={navButton} disabled={chosen === null || chosen <= 0} onClick={() => move(-1)}>
          ◀
        </button>
        <button aria-label="Next change" className={navButton} disabled={rows.length === 0 || chosen === last} onClick={() => move(1)}>
          ▶
        </button>
        <button aria-label="Fold the change list" className={navButton} onClick={() => setFolded(true)}>
          ✕
        </button>
      </div>
      {rows.length === 0 ? (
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
          {rows.map(({ step, why, name, canvas }, i) => (
            <div
              key={i}
              id={rowId(i)}
              role="option"
              aria-selected={chosen === i}
              onClick={() => choose(i)}
              className={`cursor-pointer rounded px-2 py-1 ${chosen === i ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'}`}
            >
              <div className="flex items-baseline gap-1.5">
                <span className={`shrink-0 font-mono ${MARK_COLORS[step.status]}`}>{MARKS[step.status]}</span>
                <span className="truncate" title={name}>{name}</span>
                {step.canvasId !== shownCanvasId && (
                  <span className="ml-auto max-w-[40%] shrink-0 truncate text-[10px] text-muted-foreground" title={canvas}>{canvas}</span>
                )}
              </div>
              {chosen === i && why && <p className="mt-1 text-muted-foreground">{why}</p>}
              {chosen === i && step.properties.map((prop) => <PropertyDiffLine key={prop.key} prop={prop} />)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
