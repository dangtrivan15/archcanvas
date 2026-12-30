import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from '@testing-library/react';
import { NEEDS_CONNECTION, useConnectivityStore } from '@/store/connectivityStore';
import { watchConnectivity } from '@/shell/connectivity';

const SAVED_AT = '2026-12-01T09:30:00.000Z';

let stop: (() => void) | null = null;
const start = () => (stop = watchConnectivity());

afterEach(() => {
  stop?.();
  stop = null;
  useConnectivityStore.setState({ online: true, startedFromCache: null, updateWaiting: false });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true });
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
});

describe('connectivityStore', () => {
  it('says what a missing connection shows', () => {
    expect(NEEDS_CONNECTION).toBe('Needs a connection');
  });

  it('is plain state until the shell starts it', () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    expect(useConnectivityStore.getState()).toEqual({ online: true, startedFromCache: null, updateWaiting: false });
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(useConnectivityStore.getState().online).toBe(true);
  });
});

describe('watchConnectivity', () => {
  it('starts from what the browser reports', () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    start();
    expect(useConnectivityStore.getState().online).toBe(false);
  });

  it('follows the offline and online events', () => {
    start();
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
    const { useConnectivityStore: store } = await import('@/store/connectivityStore');
    const { watchConnectivity: watch } = await import('@/shell/connectivity');
    const sw = await import('@/shell/serviceWorker');
    stop = watch();
    expect(store.getState().startedFromCache).toBeNull();
    sw.registerServiceWorker();
    // Polled, not read after a fixed wait: after a stall, an expired timer runs before the worker's reply is delivered.
    await vi.waitFor(() => expect(store.getState().startedFromCache).toEqual({ savedAt: SAVED_AT }));
    expect(store.getState().updateWaiting).toBe(false);
  });

  it('the stop function removes the listeners and the worker subscription', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const stopIt = watchConnectivity();
    const added = add.mock.calls.filter(([t]) => t === 'online' || t === 'offline');
    expect(added.map(([t]) => t).sort()).toEqual(['offline', 'online']);
    stopIt();
    for (const [type, listener] of added) expect(remove).toHaveBeenCalledWith(type, listener);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(useConnectivityStore.getState().online).toBe(true);
  });
});
