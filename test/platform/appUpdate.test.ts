import { describe, it, expect, vi } from 'vitest';
import { watchForAppUpdates } from '@/platform/appUpdate';

describe('watchForAppUpdates', () => {
  it('reports a failed on-demand load (Vite\'s vite:preloadError) until stopped', () => {
    const onUpdated = vi.fn();
    const stop = watchForAppUpdates(onUpdated);
    window.dispatchEvent(new Event('vite:preloadError'));
    expect(onUpdated).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new Event('vite:preloadError'));
    expect(onUpdated).toHaveBeenCalledTimes(1);
  });

  it('leaves the failure to its caller', () => {
    const stop = watchForAppUpdates(() => {});
    const event = new Event('vite:preloadError', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    stop();
  });
});
