import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSession, defaultSession } from '@/session';
import { useUiStore } from '@/store/uiStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource } from '@/platform/projectSource';
import { checkForUpdatesFromMenu } from '@/components/layout/checkForUpdatesFromMenu';

const installed = (n: number) =>
  new Map(Array.from({ length: n }, (_, i) => [`acme/t${i}`, '1.0.0'] as const));

describe('checkForUpdatesFromMenu acts on the session it is given', () => {
  beforeEach(() => {
    useUiStore.setState({ showRegistryStatusDialog: false, notification: null } as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ updates: [] }) }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    const a = defaultSession();
    a.file.setState({ source: null });
    a.types.setState({ remoteInstalledVersions: new Map() } as never);
  });

  it('reads the given session installed versions and edit rights, not the default one', async () => {
    const a = defaultSession();
    const b = createSession();
    // A is view-only with 1 installed; B is writable with 3, so a read from A answers differently.
    a.file.setState({ source: snapshotSource(new InMemoryFileSystem('alpha'), 'alpha', 'x') });
    b.file.setState({ source: memorySource(new InMemoryFileSystem('beta')) });
    a.types.setState({ remoteInstalledVersions: installed(1) } as never);
    b.types.setState({ remoteInstalledVersions: installed(3) } as never);

    await checkForUpdatesFromMenu(b);

    expect(useUiStore.getState().notification).toEqual({
      type: 'success',
      message: 'No updates found for your 3 community node types.',
    });
  });
});
