import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useUiStore } from '@/store/uiStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource } from '@/platform/projectSource';
import { checkForUpdatesFromMenu } from '@/components/layout/checkForUpdatesFromMenu';
import { createTestSession } from '../../../helpers/session';

const installed = (n: number) =>
  new Map(Array.from({ length: n }, (_, i) => [`acme/t${i}`, '1.0.0'] as const));

describe('checkForUpdatesFromMenu acts on the session it is given', () => {
  beforeEach(() => {
    useUiStore.setState({ showRegistryStatusDialog: false, notification: null } as never);
    // The registry answers one update for acme/t0, and B installs that type at 1.0.0.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ updates: [{ namespace: 'acme', name: 't0', latestVersion: '1.1.0' }] }),
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the given session installed versions and edit rights, not the other one', async () => {
    const a = createTestSession();
    const b = createTestSession();
    // A is view-only with 1 installed; B is writable with 3, so a read from A answers differently.
    // The update is found for B after the await. A's availableUpdates stays empty, so reading A there says "No updates found".
    a.file.setState({ source: snapshotSource(new InMemoryFileSystem('alpha'), 'alpha', 'x') });
    b.file.setState({ source: memorySource(new InMemoryFileSystem('beta')) });
    a.types.setState({ remoteInstalledVersions: installed(1) } as never);
    b.types.setState({ remoteInstalledVersions: installed(3) } as never);

    await checkForUpdatesFromMenu(b);

    expect(useUiStore.getState().notification).toEqual({
      type: 'success',
      message: '1 update available.',
    });
  });
});
