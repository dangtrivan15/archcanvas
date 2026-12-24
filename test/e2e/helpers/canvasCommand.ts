import type { Page } from '@playwright/test';

type CanvasCommand =
  | { type: 'fit-view' }
  | { type: 'auto-layout' }
  | { type: 'open-palette'; prefix?: string; mode?: 'default' | 'subsystem' };

/** Sends `command` to the website's canvas, the way the toolbar and menus do. Returns false when no canvas is on screen. */
export async function canvasCommand(page: Page, command: CanvasCommand): Promise<boolean> {
  return page.evaluate(
    (c) => (window as unknown as { __archcanvas_canvasCommand__: (c: unknown) => boolean }).__archcanvas_canvasCommand__(c),
    command,
  );
}
