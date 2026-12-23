import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/core/registry/remoteRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/registry/remoteRegistry')>();
  return {
    ...actual,
    fetchRegistryStats: vi.fn(),
  };
});

import { startRegistryService, useRegistryStatusStore } from '@/shell/registryService';
import { fetchRegistryStats } from '@/core/registry/remoteRegistry';

describe('registry service remoteStatus', () => {
  beforeEach(() => {
    useRegistryStatusStore.setState({
      remoteStatus: 'unknown',
      communityTotalCount: 0,
    });
    vi.clearAllMocks();
  });

  it('fetchRemoteRegistryStatus sets online and communityTotalCount on success', async () => {
    vi.mocked(fetchRegistryStats).mockResolvedValue({ totalNodeDefs: 42, totalNamespaces: 5, totalDownloads: 1000 });
    await useRegistryStatusStore.getState().fetchRemoteRegistryStatus();
    const state = useRegistryStatusStore.getState();
    expect(state.remoteStatus).toBe('online');
    expect(state.communityTotalCount).toBe(42);
  });

  it('fetchRemoteRegistryStatus sets offline on network error', async () => {
    vi.mocked(fetchRegistryStats).mockRejectedValue(new Error('Network error'));
    await useRegistryStatusStore.getState().fetchRemoteRegistryStatus();
    expect(useRegistryStatusStore.getState().remoteStatus).toBe('offline');
  });

  it('the stop function stops polling interval', async () => {
    vi.useFakeTimers();
    vi.mocked(fetchRegistryStats).mockResolvedValue({ totalNodeDefs: 10, totalNamespaces: 2, totalDownloads: 100 });

    // Start the polling interval (the start fetches the status synchronously)
    const stop = startRegistryService();

    const callCountAfterInit = vi.mocked(fetchRegistryStats).mock.calls.length;

    // Stop the polling interval
    stop();

    // Advance timers by 6 minutes — no additional calls should occur
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000);

    expect(vi.mocked(fetchRegistryStats).mock.calls.length).toBe(callCountAfterInit);

    vi.useRealTimers();
  });

  it('the stop function does not throw when called again', () => {
    const stop = startRegistryService();
    stop();
    expect(() => stop()).not.toThrow();
  });
});
