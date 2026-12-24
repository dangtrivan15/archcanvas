import { eventOrigin, isTextEntry } from './dom';

/** What an Escape layer is drawn as. A higher rank is drawn over a lower one: the Key, then menus, then a drag's ghost. */
export type EscapeRank = 'panel' | 'menu' | 'drag';

const RANK: Record<EscapeRank, number> = { panel: 0, menu: 1, drag: 2 };

type KeyHandler = (e: KeyboardEvent) => void;

/** Every key the workbench hears goes through its guest's one listener. */
export interface GuestKeys {
  /** Adds a shortcut handler. Handlers run in the order they were added. Returns its release. */
  listen(handler: KeyHandler): () => void;
  /**
   * Adds something Escape closes while it is drawn on top of everything else. `take` returns whether it used the
   * Escape; one that declines leaves it to the handlers. Returns its release.
   */
  pushEscape(rank: EscapeRank, take: (e: KeyboardEvent) => boolean): () => void;
}

interface Layer {
  rank: number;
  take: (e: KeyboardEvent) => boolean;
}

/** A key typed into a field or a dropdown belongs to it, and never to the page around the workbench. */
function typedInField(e: KeyboardEvent): boolean {
  const origin = eventOrigin(e);
  return (origin instanceof Element && isTextEntry(origin)) || origin instanceof HTMLSelectElement;
}

/**
 * One `keydown` and one `keyup` listener on `target()`, in the bubble phase, attached while anything is registered.
 * On the window, stopping a key reaches nobody: the window ends its path.
 */
export function createGuestKeys(target: () => Window | HTMLElement): GuestKeys {
  const handlers: { run: KeyHandler }[] = [];
  const layers: Layer[] = [];
  let attached: EventTarget | null = null;

  const topLayer = (): Layer | undefined => {
    let top: Layer | undefined;
    for (const layer of layers) if (!top || layer.rank >= top.rank) top = layer;
    return top;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const took = e.key === 'Escape' && !e.defaultPrevented && (topLayer()?.take(e) ?? false);
    if (took) e.preventDefault();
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
      attached = target();
      attached.addEventListener('keydown', onKeyDown as EventListener);
      attached.addEventListener('keyup', onKeyUp as EventListener);
    }
    return () => {
      const at = list.indexOf(entry);
      if (at < 0) return;
      list.splice(at, 1);
      if (attached && handlers.length + layers.length === 0) {
        attached.removeEventListener('keydown', onKeyDown as EventListener);
        attached.removeEventListener('keyup', onKeyUp as EventListener);
        attached = null;
      }
    };
  }

  return {
    listen: (handler) => register(handlers, { run: handler }),
    pushEscape: (rank, take) => register(layers, { rank: RANK[rank], take }),
  };
}
