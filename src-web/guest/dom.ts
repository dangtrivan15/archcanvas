/** The focused element, looking through open shadow roots: `document.activeElement` stops at a shadow host. */
export function deepActiveElement(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/**
 * Whether focus has fallen out of where `inside` is: onto nothing, onto `<body>`, onto an element no longer in the
 * page, or, with `inside` behind a shadow root, onto that root's host with nothing in the root focused. When the
 * focused element inside is removed, WebKit can leave focus on the host, or go on naming the removed element as the
 * root's focus. Focus anywhere else was put there, on a host page's own shadow host too.
 */
export function isFocusLost(el: Element | null, inside: Node): boolean {
  if (el === null || !el.isConnected || el === el.ownerDocument.body) return true;
  const root = inside.getRootNode();
  return root instanceof ShadowRoot && el === root.host && root.activeElement === null;
}

/**
 * Where an event started. A listener outside a shadow root sees `target` retargeted to the shadow host; the path
 * still starts at the element inside. Once dispatch ends the path is empty, and `target` is all there is.
 */
export function eventOrigin(e: Event): EventTarget | null {
  const first = e.composedPath()[0];
  return first instanceof Element ? first : e.target;
}

/** The topmost element at a point, asked of the root `el` lives in: `document.elementFromPoint` stops at a shadow host. */
export function elementAt(el: Element, x: number, y: number): Element | null {
  return (el.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y);
}

/** Every element at a point, topmost first, asked of the root `el` lives in, as `elementAt` asks. */
export function elementsAt(el: Element, x: number, y: number): Element[] {
  return (el.getRootNode() as Document | ShadowRoot).elementsFromPoint(x, y);
}

/** Focus is where typing edits text: there, ⌘ shortcuts (⌘Z, ⌘C, ⌘V, ⌘A) act on the text too. */
export function isTextEntry(el: Element | null): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.contentEditable === 'true')
  );
}

/**
 * The focused `el` has an Escape of its own: a text entry, a select or a combobox. A layer drawn over the canvas (the
 * Key, the change list's sheet) leaves Escape to it, and takes it from anything else: a listbox, a button, a checkbox.
 */
export function usesEscape(el: Element | null): boolean {
  return isTextEntry(el) || el instanceof HTMLSelectElement || !!el?.closest('[role="combobox"]');
}
