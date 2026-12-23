/**
 * iPadOS 26 draws a windowed app's close/minimise/resize controls over the page's top-left
 * corner. No CSS value or web API reports them: `env(safe-area-inset-*)` reads 0 in a window and
 * WebKit has no `titlebar-area-*`. They appear only for a Home Screen app in a window (a Safari tab
 * keeps them in its own toolbar, a full-screen app keeps them in the menu bar), so the page infers
 * that state: an installed app on an iPad whose window is narrower than the screen.
 */

export interface WindowShape {
  /** Opened from the Home Screen rather than in a Safari tab. */
  standalone: boolean;
  touchPoints: number;
  userAgent: string;
  innerWidth: number;
  screenWidth: number;
  screenHeight: number;
  landscape: boolean;
}

/** Whether the system's window controls sit over the page's top-left corner. */
export function windowControlsCover(s: WindowShape): boolean {
  // iPadOS Safari reports a Mac user agent; only the touch screen tells the two apart.
  const ipad = s.touchPoints > 1 && /\b(iPad|Macintosh)\b/.test(s.userAgent);
  if (!s.standalone || !ipad) return false;
  // The screen's own width along the current orientation (iPadOS may report it portrait-first).
  const long = Math.max(s.screenWidth, s.screenHeight);
  const short = Math.min(s.screenWidth, s.screenHeight);
  return s.innerWidth < (s.landscape ? long : short) - 1;
}

function shapeOf(win: Window): WindowShape {
  const orientation = win.screen.orientation?.type;
  return {
    standalone:
      win.matchMedia('(display-mode: standalone)').matches ||
      (win.navigator as Navigator & { standalone?: boolean }).standalone === true,
    touchPoints: win.navigator.maxTouchPoints ?? 0,
    userAgent: win.navigator.userAgent,
    innerWidth: win.innerWidth,
    screenWidth: win.screen.width,
    screenHeight: win.screen.height,
    landscape: orientation ? orientation.startsWith('landscape') : win.matchMedia('(orientation: landscape)').matches,
  };
}

/**
 * Keeps `data-window-controls` on the root element while the controls cover the page, so the top
 * bar can start after them (the `window-controls:` variant). Returns a function that stops watching.
 */
export function watchWindowControls(win: Window = window): () => void {
  const root = win.document.documentElement;
  const update = () => root.toggleAttribute('data-window-controls', windowControlsCover(shapeOf(win)));
  const displayMode = win.matchMedia('(display-mode: standalone)');
  update();
  win.addEventListener('resize', update);
  win.screen.orientation?.addEventListener('change', update);
  displayMode.addEventListener?.('change', update);
  return () => {
    win.removeEventListener('resize', update);
    win.screen.orientation?.removeEventListener('change', update);
    displayMode.removeEventListener?.('change', update);
  };
}
