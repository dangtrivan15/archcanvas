// The stores the E2E specs read off `window`. Each name follows the website's current session, so a
// spec that reads it after a swap sees the new session's store. Imported first by main.tsx.
import type { SessionStores } from '@/session';
import { currentSession } from './currentSession';

const SESSION_HOOKS = {
  fileStore: 'file',
  graphStore: 'graph',
  baseStore: 'base',
  diffStore: 'diff',
  validationStore: 'validation',
  registryStore: 'types',
} as const satisfies Record<string, keyof SessionStores>;

if (typeof window !== 'undefined') {
  for (const [name, key] of Object.entries(SESSION_HOOKS)) {
    Object.defineProperty(window, `__archcanvas_${name}__`, {
      configurable: true,
      get: () => currentSession()[key],
    });
  }
}
