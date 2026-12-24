// The stores the E2E specs read off `window`. The session ones follow the website's current session, so a spec that
// reads one after a swap sees the new session's store. main.tsx calls this first, before the first session is published.
import { sendToCanvas, type CanvasCommand, type SessionStores } from '@/session';
import { useUiStore } from '@/store/uiStore';
import { currentSession, subscribeCurrentSession } from './currentSession';
import { useRegistryStatusStore } from './registryService';
import { getServiceWorkerSignals } from './serviceWorker';

const SESSION_HOOKS = {
  fileStore: 'file',
  graphStore: 'graph',
  baseStore: 'base',
  diffStore: 'diff',
  validationStore: 'validation',
  registryStore: 'types',
} as const satisfies Record<string, keyof SessionStores>;

export function installWindowHooks(): void {
  for (const [name, key] of Object.entries(SESSION_HOOKS)) {
    Object.defineProperty(window, `__archcanvas_${name}__`, {
      configurable: true,
      get: () => currentSession()[key],
    });
  }
  const hooks = window as unknown as Record<string, unknown>;
  hooks.__archcanvas_uiStore__ = useUiStore;
  hooks.__archcanvas_registryStatus__ = useRegistryStatusStore;
  hooks.__archcanvas_serviceWorker__ = getServiceWorkerSignals;
  // For the view-only guarantees spec, whose open spy wraps each new session's open before it starts.
  hooks.__archcanvas_subscribeSession__ = subscribeCurrentSession;
  // For the E2E specs: a command to the website's canvas, as the toolbar and menus send it.
  hooks.__archcanvas_canvasCommand__ = (c: CanvasCommand) => sendToCanvas(currentSession(), c);
}
