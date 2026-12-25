import { createGuestKeys, type GuestKeys } from './keys';

/**
 * The page a workbench is a guest in: the whole website, or a box a host page gave it. React-free, so non-React code
 * can be handed one.
 */
export interface Guest {
  readonly keys: GuestKeys;
  /** The element that holds all the workbench draws, its app and its pop-ups: `<html>` on the website, the box in an embed. */
  readonly themeElement: HTMLElement;
  /** Where pop-ups are drawn: Radix's default on the website (`undefined`), the box's pop-up layer in an embed. */
  readonly popupContainer: HTMLElement | undefined;
  /** What a modal pop-up blocks: the whole page on the website, only the box in an embed. */
  readonly modal: 'page' | 'box';
  /** Blocks the box's app while a box-modal pop-up is open, until every hold is released. A no-op on the website. */
  holdModal(): () => void;
  /** The area the workbench has to draw in, in client coordinates: the window on the website, the box in an embed. */
  rect(): { left: number; top: number; width: number; height: number };
  /** The CSS length of the area's full height: `100vh` on the website, `100cqh` in an embed. */
  readonly fullHeight: string;
  /** Calls `onChange` whenever the area's size may have changed. Returns the function that stops it. */
  watchSize(onChange: () => void): () => void;
  /** Opens a link outside the workbench: a new tab on the website, the host page's choice in an embed. */
  openExternal(url: string): void;
  /** Whether the canvas takes the wheel: always on the website; in an embed, from a click inside the box until one outside. */
  active(): boolean;
  /** Calls `onChange` whenever `active()` changes. Returns the function that stops it. */
  subscribeActive(onChange: () => void): () => void;
  /** Stops what the guest listens to. A no-op on the website. */
  dispose(): void;
}

/** What a host page's box is made of: `.ac-root`, holding the app and its pop-ups. */
export interface EmbedParts {
  box: HTMLElement;
  app: HTMLElement;
  popups: HTMLElement;
  openExternal(url: string): void;
}

let website: Guest | undefined;

/** The website's guest, one per page. Built on the first call, so importing this module touches no page globals. */
export function websiteGuest(): Guest {
  website ??= {
    keys: createGuestKeys(() => window, () => document.documentElement),
    themeElement: document.documentElement,
    // Not `document.body`: given any container, Radix's Portal draws its content one render sooner than by default.
    popupContainer: undefined,
    modal: 'page',
    holdModal: () => () => {},
    rect: () => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }),
    fullHeight: '100vh',
    watchSize(onChange) {
      window.addEventListener('resize', onChange);
      return () => window.removeEventListener('resize', onChange);
    },
    openExternal: (url) => {
      window.open(url, '_blank', 'noopener');
    },
    active: () => true,
    subscribeActive: () => () => {},
    dispose: () => {},
  };
  return website;
}

export function createEmbedGuest(parts: EmbedParts): Guest {
  let holds = 0;
  let active = false;
  const listeners = new Set<() => void>();
  const setActive = (next: boolean) => {
    if (active === next) return;
    active = next;
    for (const l of [...listeners]) l();
  };
  const doc = parts.box.ownerDocument;
  // A focus container, out of the tab order: a press on a part of the box that takes no focus of its own (any button
  // in WebKit, the status bar) focuses the box instead of the page, so the box's keys still reach it.
  parts.box.tabIndex = -1;
  // Never stopped or prevented: the click that activates the box also does what it would have done.
  const onBoxDown = () => setActive(true);
  const onDocDown = (e: Event) => {
    if (!e.composedPath().includes(parts.box)) setActive(false);
  };
  const onFocusOut = (e: FocusEvent) => {
    // A null relatedTarget is a click on a non-focusable part of the box, right after the press that activated it.
    const to = e.relatedTarget;
    if (to instanceof Node && !within(parts.box, to)) setActive(false);
  };
  // Over an inactive box a pinch (ctrl + wheel) never reaches the canvas, which would swallow it: the browser zooms the host page.
  const onWheel = (e: WheelEvent) => {
    if (!active && e.ctrlKey) e.stopPropagation();
  };
  parts.box.addEventListener('wheel', onWheel, { capture: true, passive: true });
  parts.box.addEventListener('pointerdown', onBoxDown, true);
  doc.addEventListener('pointerdown', onDocDown, true);
  parts.box.addEventListener('focusout', onFocusOut);
  return {
    keys: createGuestKeys(() => parts.box, () => parts.box),
    themeElement: parts.box,
    popupContainer: parts.popups,
    modal: 'box',
    holdModal() {
      if (holds++ === 0) parts.app.inert = true;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--holds === 0) parts.app.inert = false;
      };
    },
    rect: () => parts.box.getBoundingClientRect(),
    fullHeight: '100cqh',
    watchSize(onChange) {
      const observer = new ResizeObserver(onChange);
      observer.observe(parts.box);
      return () => observer.disconnect();
    },
    openExternal: parts.openExternal,
    active: () => active,
    subscribeActive(onChange) {
      listeners.add(onChange);
      return () => void listeners.delete(onChange);
    },
    dispose() {
      parts.box.removeEventListener('wheel', onWheel, true);
      parts.box.removeEventListener('pointerdown', onBoxDown, true);
      doc.removeEventListener('pointerdown', onDocDown, true);
      parts.box.removeEventListener('focusout', onFocusOut);
      listeners.clear();
    },
  };
}

/** Whether `node` is `box` or below it, looking out of shadow roots: `box.contains` can't see a host-page node's way in. */
function within(box: HTMLElement, node: Node): boolean {
  for (let n: Node | null = node; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n === box) return true;
  return false;
}

/** The element a pop-up drawn by hand goes in, as Radix's would. */
export function popupParent(guest: Guest): HTMLElement {
  return guest.popupContainer ?? document.body;
}
