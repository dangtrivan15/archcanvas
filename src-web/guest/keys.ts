import { eventOrigin, isTextEntry } from './dom';

/** What an Escape layer is drawn as. A higher rank is drawn over a lower one: the Key, then menus, then a drag's ghost. */
export type EscapeRank = 'panel' | 'menu' | 'drag';

const RANK: Record<EscapeRank, number> = { panel: 0, menu: 1, drag: 2 };

/**
 * A menu or a drag is drawn over whatever has focus (a canvas node, whose own Escape unselects it), so it is offered
 * Escape in the capture phase, before that element hears it. The Key waits for the bubble phase.
 */
const IN_CAPTURE: Record<EscapeRank, boolean> = { panel: false, menu: true, drag: true };

type KeyHandler = (e: KeyboardEvent) => void;

/** Every key the workbench hears goes through its guest's listeners. */
export interface GuestKeys {
  /** Adds a shortcut handler. Handlers run in the order they were added. Returns its release. */
  listen(handler: KeyHandler): () => void;
  /**
   * Adds something Escape closes while it is drawn on top of everything else. `take` returns whether it used the
   * Escape; one that declines leaves it to the handlers. A menu or a drag is offered it before the focused element
   * hears it, the Key after. Returns its release.
   */
  pushEscape(rank: EscapeRank, take: (e: KeyboardEvent) => boolean): () => void;
}

interface Layer {
  rank: number;
  inCapture: boolean;
  take: (e: KeyboardEvent) => boolean;
}

/** A key typed into a field or a dropdown belongs to it, and never to the page around the workbench. */
function typedInField(e: KeyboardEvent): boolean {
  const origin = eventOrigin(e);
  return (origin instanceof Element && isTextEntry(origin)) || origin instanceof HTMLSelectElement;
}

/**
 * A `keydown` and a `keyup` listener on `target()` in the bubble phase, and a `keydown` listener on `root()` in the
 * capture phase, attached while anything is registered. `root()` holds everything the workbench draws, so its capture
 * listener runs after Radix's (in the capture phase, on its layer's root node: the box's shadow root in an embed, the
 * document on the website) and before any element inside. On the window, stopping a key reaches nobody: the window
 * ends its path.
 */
export function createGuestKeys(target: () => Window | HTMLElement, root: () => HTMLElement): GuestKeys {
  const handlers: { run: KeyHandler }[] = [];
  const layers: Layer[] = [];
  let attached: { target: EventTarget; root: EventTarget } | null = null;

  const topLayer = (): Layer | undefined => {
    let top: Layer | undefined;
    for (const layer of layers) if (!top || layer.rank >= top.rank) top = layer;
    return top;
  };

  /** Only the top layer is offered Escape, and only in the pass its rank takes it in. */
  const offerEscape = (e: KeyboardEvent, inCapture: boolean): boolean => {
    if (e.key !== 'Escape' || e.defaultPrevented) return false;
    const top = topLayer();
    return top?.inCapture === inCapture && top.take(e);
  };

  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (!offerEscape(e, true)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (offerEscape(e, false)) e.preventDefault();
    else for (const handler of [...handlers]) handler.run(e);
    // A key the workbench handled, or typed into one of its fields, doesn't also act on the host page.
    if (e.defaultPrevented || typedInField(e)) e.stopPropagation();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (typedInField(e)) e.stopPropagation();
  };

  function register<T>(list: T[], entry: T): () => void {
    list.push(entry);
    if (!attached) {
      attached = { target: target(), root: root() };
      attached.root.addEventListener('keydown', onKeyDownCapture as EventListener, true);
      attached.target.addEventListener('keydown', onKeyDown as EventListener);
      attached.target.addEventListener('keyup', onKeyUp as EventListener);
    }
    return () => {
      const at = list.indexOf(entry);
      if (at < 0) return;
      list.splice(at, 1);
      if (attached && handlers.length + layers.length === 0) {
        attached.root.removeEventListener('keydown', onKeyDownCapture as EventListener, true);
        attached.target.removeEventListener('keydown', onKeyDown as EventListener);
        attached.target.removeEventListener('keyup', onKeyUp as EventListener);
        attached = null;
      }
    };
  }

  return {
    listen: (handler) => register(handlers, { run: handler }),
    pushEscape: (rank, take) => register(layers, { rank: RANK[rank], inCapture: IN_CAPTURE[rank], take }),
  };
}
