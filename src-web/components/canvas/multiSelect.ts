/** The key that adds a clicked node to the selection on this platform, besides Shift. */
export type PlatformKey = 'Meta' | 'Control';

/**
 * Meta on a Mac and Control anywhere else, read from the user agent. This is ReactFlow's own rule
 * for its default multi-select key, so a Cmd-click (Ctrl-click off a Mac) adds as it always has.
 */
export function multiSelectKeyFor(userAgent: string | undefined): PlatformKey {
  return userAgent?.includes('Mac') ? 'Meta' : 'Control';
}

const PLATFORM_KEY = multiSelectKeyFor(typeof navigator === 'undefined' ? undefined : navigator.userAgent);

/**
 * ReactFlow's `multiSelectionKeyCode`: while one of these is held, its click adds a node to (or
 * takes it from) the selection. One array for the app's lifetime, so ReactFlow listens once.
 */
export const MULTI_SELECT_KEYS: string[] = [PLATFORM_KEY, 'Shift'];

/**
 * True when a click adds to (or takes from) the selection: the app's click handlers and ReactFlow
 * both act on every click, so they must agree on the keys.
 */
export function isMultiSelectClick(
  e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean },
  key: PlatformKey = PLATFORM_KEY,
): boolean {
  return e.shiftKey || (key === 'Meta' ? e.metaKey : e.ctrlKey);
}
