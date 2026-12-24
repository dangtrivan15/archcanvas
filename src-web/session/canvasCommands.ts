import type { Session, SessionView } from './session';

/** What the toolbars, menus, palette and keys can ask of the canvas on screen. Plain data. */
export type CanvasCommand =
  | { type: 'fit-view' }
  | { type: 'auto-layout' }
  | { type: 'open-palette'; prefix?: string; mode?: 'default' | 'subsystem' };

/** Sends `command` to the session's canvas. False when no canvas is on screen to take it. */
export function sendToCanvas(session: Session, command: CanvasCommand): boolean {
  const handle = session.view.command;
  if (!handle) return false;
  handle(command);
  return true;
}

/**
 * Registers the canvas's handler on `view`. The release clears the slot only if it still holds
 * `handle`, so a later registration (StrictMode's second mount, a swapped canvas) is never undone.
 */
export function registerCanvasCommands(view: SessionView, handle: (command: CanvasCommand) => void): () => void {
  view.command = handle;
  return () => {
    if (view.command === handle) view.command = null;
  };
}
