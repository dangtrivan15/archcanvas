/**
 * The website's service worker (`public/sw.js`) saves the app so it can start without a network.
 * This registers it and reports two facts for the UI:
 * - `startedFromCache`: this page came from the saved copy (the network failed or was too slow),
 *   with the time that copy was built;
 * - `updateWaiting`: a newer build than this page's is installed and waits for its turn.
 */
export interface ServiceWorkerSignals {
  startedFromCache: { savedAt: string } | null;
  updateWaiting: boolean;
}

let signals: ServiceWorkerSignals = { startedFromCache: null, updateWaiting: false };
const listeners = new Set<(s: ServiceWorkerSignals) => void>();

function report(patch: Partial<ServiceWorkerSignals>): void {
  signals = { ...signals, ...patch };
  for (const listener of listeners) listener(signals);
}

export function getServiceWorkerSignals(): ServiceWorkerSignals {
  return signals;
}

export function subscribeServiceWorker(listener: (s: ServiceWorkerSignals) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Sends `type` to a worker over its own channel and resolves with the reply, or with null when the
 * worker can't be asked. Never rejects: what a worker can't tell us is simply not reported.
 */
function ask<T>(worker: ServiceWorker, type: string): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        channel.port1.close();
        resolve(event.data as T);
      };
      worker.postMessage({ type }, [channel.port2]);
    } catch {
      resolve(null);
    }
  });
}

/** The build this page runs, which the precache plugin writes into index.html. */
function pageBuild(): string | null {
  return document.querySelector<HTMLMetaElement>('meta[name="archcanvas-build"]')?.content || null;
}

function watchForUpdates(registration: ServiceWorkerRegistration | null | undefined): void {
  // A browser that blocks workers can resolve with no registration: there is nothing to watch.
  if (!registration) return;
  // Page loads go to the network first, so a page loaded after a deploy already runs the new
  // build while the new worker waits: only a waiting worker of another build is news.
  const checkWaiting = () => {
    const waiting = registration.waiting;
    const build = pageBuild();
    if (!waiting || !build) return;
    void ask<{ build: string }>(waiting, 'archcanvas:build').then((reply) => {
      if (reply && reply.build !== build && !signals.updateWaiting) report({ updateWaiting: true });
    });
  };
  checkWaiting();
  registration.addEventListener('updatefound', () => {
    const installing = registration.installing;
    installing?.addEventListener('statechange', () => {
      if (installing.state === 'installed') checkWaiting();
    });
  });
  // A tab can stay open for days; coming back to it is when a new deploy is worth looking for.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // Offline the check fails, and a registration that is gone can't be checked: either way there
    // is no deploy to report, so neither a rejection nor a throw reaches the page.
    try {
      registration.update().catch(() => {});
    } catch {
      // Thrown instead of rejected: the same nothing to report.
    }
  });
}

/**
 * The page's service worker container, or null where there is none. Reading it throws a
 * SecurityError in some pages (a sandboxed frame without allow-same-origin, a browser with
 * storage blocked), and those start without a worker like any other.
 */
function serviceWorkerContainer(): ServiceWorkerContainer | null {
  try {
    return typeof navigator === 'undefined' ? null : (navigator.serviceWorker ?? null);
  } catch {
    return null;
  }
}

function couldNotRegister(error: unknown): void {
  // The app runs as before without it; only starting offline is lost.
  console.warn('ArchCanvas could not register its service worker:', error);
}

/**
 * Registers the worker. Does nothing on the dev server, in a browser without service workers, or
 * in a page that isn't allowed to use them. Never throws: the app starts either way.
 */
export function registerServiceWorker(): void {
  if (import.meta.env.DEV) return;
  const container = serviceWorkerContainer();
  if (!container) return;
  let controller: ServiceWorker | null;
  let registering: Promise<ServiceWorkerRegistration>;
  try {
    controller = container.controller;
    registering = container.register('/sw.js');
  } catch (error) {
    couldNotRegister(error);
    return;
  }
  registering.then(watchForUpdates, couldNotRegister);
  if (controller) {
    void ask<{ fromCache: boolean; savedAt: string }>(controller, 'archcanvas:served-how').then((reply) => {
      if (reply?.fromCache) report({ startedFromCache: { savedAt: reply.savedAt } });
    });
  }
}

// Expose for E2E tests (Playwright can't import bundled modules).
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_serviceWorker__ = getServiceWorkerSignals;
}
