/**
 * The app loads some of its code on demand, from files whose names change with every release.
 * A page opened before a release asks for the old names and gets nothing; Vite then fires
 * `vite:preloadError` on the window, and the import still fails for its caller. Until the page
 * reloads, anything loaded on demand (the code that reads a chosen folder, for one) fails.
 */
export function watchForAppUpdates(onUpdated: () => void): () => void {
  const listener = () => onUpdated();
  window.addEventListener('vite:preloadError', listener);
  return () => window.removeEventListener('vite:preloadError', listener);
}
