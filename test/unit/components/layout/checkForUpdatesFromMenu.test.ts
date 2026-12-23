import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { defaultSession } from '@/session';
import { useRegistryStore } from '@/store/registryStore';
import { useRegistryStatusStore } from '@/shell/registryService';
import { useUiStore } from '@/store/uiStore';
import { useFileStore } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { checkForUpdatesFromMenu } from '@/components/layout/checkForUpdatesFromMenu';

const installed = (n: number) =>
  new Map(Array.from({ length: n }, (_, i) => [`acme/t${i}`, '1.0.0'] as const));

/** The registry's check-updates endpoint answers with these updates. */
function registryAnswers(updates: Array<{ namespace: string; name: string; latestVersion: string }>) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ updates }) }));
}

/** The registry can't be reached. */
function registryUnreachable() {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
}

describe('Registry › Check for Updates', () => {
  beforeEach(() => {
    useUiStore.setState({ showRegistryStatusDialog: false, notification: null } as never);
    useRegistryStore.setState({
      remoteInstalledVersions: new Map(),
      availableUpdates: new Map(),
      updatesCheckStatus: 'idle',
    } as never);
    useRegistryStatusStore.setState({ pinnedVersions: new Map(), remoteStatus: 'online' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the dialog and says there is nothing to check when nothing is installed', async () => {
    await checkForUpdatesFromMenu(defaultSession());
    expect(useUiStore.getState().showRegistryStatusDialog).toBe(true);
    expect(useUiStore.getState().notification).toEqual({
      type: 'success',
      message: 'No community node types are installed, so there is nothing to update.',
    });
  });

  it('reports how many updates the check found', async () => {
    useRegistryStore.setState({ remoteInstalledVersions: installed(2) } as never);
    registryAnswers([{ namespace: 'acme', name: 't0', latestVersion: '1.1.0' }]);
    await checkForUpdatesFromMenu(defaultSession());
    expect(useUiStore.getState().notification).toEqual({ type: 'success', message: '1 update available.' });
  });

  it('says none were found when the check comes back empty', async () => {
    useRegistryStore.setState({ remoteInstalledVersions: installed(2) } as never);
    registryAnswers([]);
    await checkForUpdatesFromMenu(defaultSession());
    expect(useUiStore.getState().notification).toEqual({
      type: 'success',
      message: 'No updates found for your 2 community node types.',
    });
  });

  it('says the registry could not be reached when the check fails, though the last ping said online', async () => {
    useRegistryStore.setState({ remoteInstalledVersions: installed(1) } as never);
    useRegistryStatusStore.setState({ remoteStatus: 'online' });
    registryUnreachable();
    await checkForUpdatesFromMenu(defaultSession());
    expect(useUiStore.getState().notification).toEqual({
      type: 'error',
      message: "Couldn't reach the community registry, so updates weren't checked.",
    });
  });

  it('reports what the check found though the last ping said offline', async () => {
    useRegistryStore.setState({ remoteInstalledVersions: installed(1) } as never);
    useRegistryStatusStore.setState({ remoteStatus: 'offline' });
    registryAnswers([{ namespace: 'acme', name: 't0', latestVersion: '2.0.0' }]);
    await checkForUpdatesFromMenu(defaultSession());
    expect(useUiStore.getState().notification).toEqual({ type: 'success', message: '1 update available.' });

    registryAnswers([]);
    await checkForUpdatesFromMenu(defaultSession());
    expect(useUiStore.getState().notification).toEqual({
      type: 'success',
      message: 'No updates found for your 1 community node type.',
    });
  });

  it('leaves no message behind when the dialog is closed before the check finishes', async () => {
    useRegistryStore.setState({ remoteInstalledVersions: installed(1) } as never);
    let answer!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            answer = () => resolve({ ok: true, json: async () => ({ updates: [] }) });
          }),
      ),
    );

    const check = checkForUpdatesFromMenu(defaultSession());
    useUiStore.getState().closeRegistryStatusDialog();
    answer();
    await check;

    expect(useUiStore.getState().notification).toBeNull();
  });

  it('on a view-only project says so, makes no request and never claims no updates', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const source = snapshotSource(new InMemoryFileSystem('p'), 'p', 'd');
    useFileStore.setState({ source } as never);
    try {
      useRegistryStore.setState({ remoteInstalledVersions: installed(2) } as never);
      await checkForUpdatesFromMenu(defaultSession());
      const n = useUiStore.getState().notification;
      expect(n).toEqual({ type: 'error', message: VIEW_ONLY_TEXT });
      expect(n?.message).not.toMatch(/No updates found/);
      expect(fetchMock).toHaveBeenCalledTimes(0);
    } finally {
      useFileStore.setState({ source: null } as never);
    }
  });
});
