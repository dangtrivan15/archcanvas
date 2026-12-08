/**
 * Abstraction for opening URLs in the system browser.
 * Uses window.open with noopener/noreferrer.
 *
 * This module is URL-agnostic — it accepts any string and has no knowledge of registry URLs.
 */
export interface UrlLauncher {
  open(url: string): Promise<void>;
}

class WebUrlLauncher implements UrlLauncher {
  async open(url: string): Promise<void> {
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) {
      // Popup was blocked; fall back to same-tab navigation
      window.location.href = url;
    }
  }
}

/**
 * Return the UrlLauncher implementation.
 * Accepts an override for testability (dependency injection).
 */
export function createUrlLauncher(override?: UrlLauncher): UrlLauncher {
  if (override) return override;

  return new WebUrlLauncher();
}
