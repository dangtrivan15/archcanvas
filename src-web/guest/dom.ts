/** The focused element, looking through open shadow roots: `document.activeElement` stops at a shadow host. */
export function deepActiveElement(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/**
 * Where an event started. A listener outside a shadow root sees `target` retargeted to the shadow host; the path
 * still starts at the element inside. Once dispatch ends the path is empty, and `target` is all there is.
 */
export function eventOrigin(e: Event): EventTarget | null {
  const first = e.composedPath()[0];
  return first instanceof Element ? first : e.target;
}

/** Focus is where typing edits text: there, ⌘ shortcuts (⌘Z, ⌘C, ⌘V, ⌘A) act on the text too. */
export function isTextEntry(el: Element | null): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.contentEditable === 'true')
  );
}
