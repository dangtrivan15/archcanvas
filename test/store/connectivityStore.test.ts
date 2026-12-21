import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from '@testing-library/react';

const SAVED_AT = '2026-12-01T09:30:00.000Z';
const flush = () => new Promise((r) => setTimeout(r, 20));

async function load() {
  vi.resetModules();
  return import('@/store/connectivityStore');
}

afterEach(() => {
  vi.unstubAllEnvs();
  Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

describe('connectivityStore', () => {
  it('says what a missing connection shows', async () => {
    const { NEEDS_CONNECTION } = await load();
    expect(NEEDS_CONNECTION).toBe('Needs a connection');
  });

  it('starts from what the browser reports', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const { useConnectivityStore } = await load();
    expect(useConnectivityStore.getState().online).toBe(false);
  });

  it('follows the offline and online events', async () => {
    const { useConnectivityStore } = await load();
    expect(useConnectivityStore.getState().online).toBe(true);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(useConnectivityStore.getState().online).toBe(false);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(useConnectivityStore.getState().online).toBe(true);
  });

  it('follows the service worker signals', async () => {
    vi.stubEnv('DEV', false);
    const controller = {
      postMessage(_m: unknown, transfer: MessagePort[]) {
        transfer[0].postMessage({ fromCache: true, savedAt: SAVED_AT });
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { controller, register: vi.fn(async () => new EventTarget()) },
      configurable: true,
    });
    vi.resetModules();
    const { useConnectivityStore } = await import('@/store/connectivityStore');
    const sw = await import('@/platform/serviceWorker');
    expect(useConnectivityStore.getState().startedFromCache).toBeNull();
    sw.registerServiceWorker();
    await flush();
    expect(useConnectivityStore.getState().startedFromCache).toEqual({ savedAt: SAVED_AT });
    expect(useConnectivityStore.getState().updateWaiting).toBe(false);
  });
});
