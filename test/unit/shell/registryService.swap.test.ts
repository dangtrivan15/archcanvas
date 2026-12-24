import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as service from '@/shell/registryService';
import { startRegistryService, useRegistryStatusStore } from '@/shell/registryService';
import { currentSession, replaceSession } from '@/shell/currentSession';
import { CHECK, FIVE_MINUTES, STATS, stubRegistry, viewOnlyProjectIn, writableProject } from './registryFixtures';

// The registry service follows the website's session across each swap: a project's types load starts or stops
// the network work in the session that is current, and a swap itself asks the registry nothing (R4).

let registry: ReturnType<typeof stubRegistry>;
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  replaceSession();
  registry = stubRegistry();
  useRegistryStatusStore.setState({ remoteStatus: 'unknown', communityTotalCount: 0 });
});

afterEach(() => {
  stop?.();
  stop = undefined;
  currentSession().dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the registry service across a swap', () => {
  it('a swap fetches nothing', async () => {
    stop = startRegistryService();
    expect(registry.count(STATS)).toBe(1);
    const before = currentSession();

    const next = replaceSession();
    await vi.advanceTimersByTimeAsync(0);

    expect(next).not.toBe(before);
    expect(registry.requests).toEqual([STATS]);
  });

  it('a writable load in the new session runs the sync, the check and a fetch once; a load set on the old one runs nothing', async () => {
    const sync = vi.spyOn(service, 'syncOfficialNodeDefs').mockResolvedValue();
    stop = startRegistryService();
    const old = currentSession();
    const oldFs = writableProject('old');
    await old.types.getState().initialize(oldFs);
    await vi.advanceTimersByTimeAsync(0);
    // Positive control: the session the service started on is watched.
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls[0][0]).toBe(old);

    const next = replaceSession();
    sync.mockClear();
    registry.clear();
    const fs = writableProject('new');
    await next.types.getState().initialize(fs);
    await vi.advanceTimersByTimeAsync(0);

    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls[0][0]).toBe(next);
    expect(sync.mock.calls[0][1]).toBe(fs);
    expect(registry.count(CHECK)).toBe(1);
    expect(registry.count(STATS)).toBe(1);

    // The old session's own project, loaded again there: it would run the follow-up work were it still watched.
    sync.mockClear();
    registry.clear();
    old.types.setState({ loaded: { fs: oldFs, writable: true, seq: 1_000_000 } });
    await vi.advanceTimersByTimeAsync(0);

    expect(sync).not.toHaveBeenCalled();
    expect(registry.requests).toEqual([]);
  });

  it('a view-only load in the new session stops the poll', async () => {
    const sync = vi.spyOn(service, 'syncOfficialNodeDefs');
    stop = startRegistryService();
    const next = replaceSession();
    registry.clear();

    await next.types.getState().initialize(viewOnlyProjectIn(next));
    await vi.advanceTimersByTimeAsync(3 * FIVE_MINUTES);

    expect(registry.requests).toEqual([]);
    expect(sync).not.toHaveBeenCalled();
  });

  it('after a view-only load, a swap to the start screen leaves the poll stopped (R4)', async () => {
    stop = startRegistryService();
    const viewing = replaceSession();
    await viewing.types.getState().initialize(viewOnlyProjectIn(viewing));
    registry.clear();

    // Back to the start screen: the shell's swap to a fresh session with no project.
    const startScreen = replaceSession();
    expect(startScreen.file.getState().fs).toBeNull();
    await vi.advanceTimersByTimeAsync(3 * FIVE_MINUTES);

    expect(registry.requests).toEqual([]);
  });
});
