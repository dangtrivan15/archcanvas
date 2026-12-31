import { describe, it, expect, vi, beforeEach } from 'vitest';
import { syncOfficialNodeDefs } from '@/core/registry/officialSync';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { LockfileData } from '@/core/registry/lockfile';

vi.mock('@/core/registry/remoteRegistry', () => ({
  browseRegistry: vi.fn(),
  checkUpdatesRemote: vi.fn(),
}));

vi.mock('@/core/registry/installer', () => ({
  downloadAndInstallNodeDef: vi.fn(),
}));

import { browseRegistry, checkUpdatesRemote } from '@/core/registry/remoteRegistry';
import { downloadAndInstallNodeDef } from '@/core/registry/installer';

const OFFICIAL_NAMESPACES = [
  'compute', 'data', 'messaging', 'network', 'client',
  'integration', 'security', 'observability', 'ai', 'zone',
];

function makeSummary(namespace: string, name: string) {
  return { namespace, name, isOfficial: true, latestVer: '1.0.0', tags: [], downloadCount: 0 };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('syncOfficialNodeDefs', () => {
  describe('Branch A — no remote-official entries in lockfile', () => {
    it('calls browseRegistry once per namespace (10 times) when lockfile is null', async () => {
      vi.mocked(browseRegistry).mockResolvedValue({ items: [], total: 0 });

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, null);

      expect(browseRegistry).toHaveBeenCalledTimes(10);
      for (const ns of OFFICIAL_NAMESPACES) {
        expect(browseRegistry).toHaveBeenCalledWith({ namespace: ns }, undefined);
      }
    });

    it('official sync requests the zone namespace', async () => {
      vi.mocked(browseRegistry).mockResolvedValue({ items: [], total: 0 });
      await syncOfficialNodeDefs(new InMemoryFileSystem(), null);
      expect(browseRegistry).toHaveBeenCalledWith({ namespace: 'zone' }, undefined);
    });

    it('calls browseRegistry once per namespace when lockfile has no remote-official entries', async () => {
      vi.mocked(browseRegistry).mockResolvedValue({ items: [], total: 0 });

      const lockfile: LockfileData = {
        lockfileVersion: 1,
        resolvedAt: '2026-01-01T00:00:00Z',
        entries: {
          'custom/widget': { version: '1.0.0', source: 'local' },
        },
      };

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, lockfile);

      expect(browseRegistry).toHaveBeenCalledTimes(10);
    });

    it('calls downloadAndInstallNodeDef with remote-official for each returned summary', async () => {
      const computeSummary = makeSummary('compute', 'service');
      const dataSummary = makeSummary('data', 'database');

      vi.mocked(browseRegistry).mockImplementation(async (opts) => {
        if (opts.namespace === 'compute') return { items: [computeSummary], total: 1 };
        if (opts.namespace === 'data') return { items: [dataSummary], total: 1 };
        return { items: [], total: 0 };
      });

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, null);

      expect(downloadAndInstallNodeDef).toHaveBeenCalledWith(
        fs, computeSummary, 'remote-official', undefined,
      );
      expect(downloadAndInstallNodeDef).toHaveBeenCalledWith(
        fs, dataSummary, 'remote-official', undefined,
      );
    });

    it('does not abort remaining namespaces when one namespace throws', async () => {
      let callCount = 0;
      vi.mocked(browseRegistry).mockImplementation(async (opts) => {
        callCount++;
        if (opts.namespace === 'compute') throw new Error('Network error');
        return { items: [], total: 0 };
      });

      const fs = new InMemoryFileSystem();
      await expect(syncOfficialNodeDefs(fs, null)).resolves.not.toThrow();

      // All 10 namespaces should have been attempted
      expect(callCount).toBe(10);
    });

    it('passes signal to browseRegistry in Branch A', async () => {
      vi.mocked(browseRegistry).mockResolvedValue({ items: [], total: 0 });

      const controller = new AbortController();
      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, null, controller.signal);

      expect(browseRegistry).toHaveBeenCalledWith(expect.anything(), controller.signal);
    });

    it('returns false when no downloads occurred (Branch A, no items)', async () => {
      vi.mocked(browseRegistry).mockResolvedValue({ items: [], total: 0 });

      const fs = new InMemoryFileSystem();
      const result = await syncOfficialNodeDefs(fs, null);

      expect(result).toBe(false);
    });

    it('returns true when at least one download occurred (Branch A)', async () => {
      vi.mocked(browseRegistry).mockImplementation(async (opts) => {
        if (opts.namespace === 'compute') return { items: [makeSummary('compute', 'service')], total: 1 };
        return { items: [], total: 0 };
      });
      vi.mocked(downloadAndInstallNodeDef).mockResolvedValue(undefined);

      const fs = new InMemoryFileSystem();
      const result = await syncOfficialNodeDefs(fs, null);

      expect(result).toBe(true);
    });
  });

  describe('Branch B — remote-official entries exist in lockfile', () => {
    const lockfileWithOfficials: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-01-01T00:00:00Z',
      entries: {
        'compute/service': { version: '1.0.0', source: 'remote-official' },
        'data/database': { version: '1.0.0', source: 'remote-official' },
        'custom/widget': { version: '1.0.0', source: 'local' },
      },
    };

    it('calls checkUpdatesRemote once with official entries', async () => {
      vi.mocked(checkUpdatesRemote).mockResolvedValue([]);

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, lockfileWithOfficials);

      expect(checkUpdatesRemote).toHaveBeenCalledTimes(1);
      expect(checkUpdatesRemote).toHaveBeenCalledWith(
        expect.arrayContaining([
          { namespace: 'compute', name: 'service' },
          { namespace: 'data', name: 'database' },
        ]),
        undefined,
      );
    });

    it('only passes official entries (not community) to checkUpdatesRemote', async () => {
      const lockfileWithMixed: LockfileData = {
        lockfileVersion: 1,
        resolvedAt: '2026-01-01T00:00:00Z',
        entries: {
          'compute/service': { version: '1.0.0', source: 'remote-official' },
          'data/database': { version: '1.0.0', source: 'remote-official' },
          'community/widget': { version: '1.0.0', source: 'remote' },
          'community/other': { version: '2.0.0', source: 'remote' },
        },
      };

      vi.mocked(checkUpdatesRemote).mockResolvedValue([]);

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, lockfileWithMixed);

      const [entries] = vi.mocked(checkUpdatesRemote).mock.calls[0];
      // Only the 2 remote-official entries should be passed, not the 2 remote entries
      expect(entries).toHaveLength(2);
      expect(entries).toEqual(
        expect.arrayContaining([
          { namespace: 'compute', name: 'service' },
          { namespace: 'data', name: 'database' },
        ]),
      );
    });

    it('does not call browseRegistry or the installer when there are no changed entries', async () => {
      vi.mocked(checkUpdatesRemote).mockResolvedValue([]);

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, lockfileWithOfficials);

      expect(browseRegistry).not.toHaveBeenCalled();
      expect(downloadAndInstallNodeDef).not.toHaveBeenCalled();
    });

    it('downloads the changed version once and forwards cancellation', async () => {
      vi.mocked(checkUpdatesRemote).mockResolvedValue([
        { namespace: 'compute', name: 'service', latestVersion: '2.0.0' },
        { namespace: 'data', name: 'database', latestVersion: '0.9.0' },
        { namespace: 'other', name: 'thing', latestVersion: '2.0.0' },
      ]);
      const fs = new InMemoryFileSystem();
      const { signal } = new AbortController();
      expect(await syncOfficialNodeDefs(fs, lockfileWithOfficials, signal)).toBe(true);
      expect(checkUpdatesRemote).toHaveBeenCalledWith(expect.anything(), signal);
      expect(downloadAndInstallNodeDef).toHaveBeenCalledTimes(1);
      expect(downloadAndInstallNodeDef).toHaveBeenCalledWith(
        fs, { namespace: 'compute', name: 'service', latestVer: '2.0.0' }, 'remote-official', signal,
      );
    });

    it('hydrates built-ins even when a stack was installed first, and checks the stack separately', async () => {
      vi.mocked(browseRegistry).mockResolvedValue({ items: [], total: 0 });
      vi.mocked(checkUpdatesRemote).mockResolvedValue([]);
      await syncOfficialNodeDefs(new InMemoryFileSystem(), {
        ...lockfileWithOfficials, entries: { 'postgres/server': { version: '1.0.0', source: 'remote-official' } },
      });
      expect(browseRegistry).toHaveBeenCalledTimes(10);
      expect(browseRegistry).not.toHaveBeenCalledWith({ namespace: 'postgres' }, undefined);
      expect(checkUpdatesRemote).toHaveBeenCalledWith([{ namespace: 'postgres', name: 'server' }], undefined);
    });

    it('filters unverified types even inside the built-in namespaces', async () => {
      vi.mocked(browseRegistry).mockImplementation(async ({ namespace }) => ({
        items: [{ ...makeSummary(namespace!, 'extra'), isOfficial: false }], total: 1,
      }));
      expect(await syncOfficialNodeDefs(new InMemoryFileSystem(), null)).toBe(false);
      expect(downloadAndInstallNodeDef).not.toHaveBeenCalled();
    });

    it('splits updates into batches of at most 50', async () => {
      vi.mocked(checkUpdatesRemote).mockResolvedValue([]);
      const entries = Object.fromEntries(Array.from({ length: 51 }, (_, i) =>
        [`data/job${i}`, { source: 'remote-official' as const, version: '1.0.0' }]));
      await syncOfficialNodeDefs(new InMemoryFileSystem(), { ...lockfileWithOfficials, entries });
      expect(vi.mocked(checkUpdatesRemote).mock.calls.map(([batch]) => batch.length)).toEqual([50, 1]);
    });

    it('skips download if latestVersion matches installed version', async () => {
      vi.mocked(checkUpdatesRemote).mockResolvedValue([
        // latestVersion matches what lockfile has (1.0.0)
        { namespace: 'compute', name: 'service', latestVersion: '1.0.0' },
      ]);

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, lockfileWithOfficials);

      expect(downloadAndInstallNodeDef).not.toHaveBeenCalled();
    });

    it('returns false when no downloads occurred (Branch B, no changes)', async () => {
      vi.mocked(checkUpdatesRemote).mockResolvedValue([]);

      const fs = new InMemoryFileSystem();
      const result = await syncOfficialNodeDefs(fs, lockfileWithOfficials);

      expect(result).toBe(false);
    });

    it('continues processing other entries when a download fails', async () => {
      vi.mocked(checkUpdatesRemote).mockResolvedValue([
        { namespace: 'compute', name: 'service', latestVersion: '2.0.0' },
        { namespace: 'data', name: 'database', latestVersion: '3.0.0' },
      ]);
      vi.mocked(downloadAndInstallNodeDef).mockRejectedValueOnce(new Error('Install failed'));
      expect(await syncOfficialNodeDefs(new InMemoryFileSystem(), lockfileWithOfficials)).toBe(true);
      expect(downloadAndInstallNodeDef).toHaveBeenCalledTimes(2);
    });
  });

  describe('Error handling', () => {
    it('swallows top-level errors and always resolves', async () => {
      vi.mocked(checkUpdatesRemote).mockRejectedValue(new Error('Fatal network error'));

      const lockfileWithOfficials: LockfileData = {
        lockfileVersion: 1,
        resolvedAt: '2026-01-01T00:00:00Z',
        entries: {
          'compute/service': { version: '1.0.0', source: 'remote-official' },
        },
      };

      const fs = new InMemoryFileSystem();
      const result = await syncOfficialNodeDefs(fs, lockfileWithOfficials);
      expect(result).toBe(false);
    });

    it('continues downloading remaining items in Branch A when per-namespace install throws', async () => {
      vi.mocked(browseRegistry).mockImplementation(async (opts) => {
        return { items: [makeSummary(opts.namespace!, 'node')], total: 1 };
      });
      let installCount = 0;
      vi.mocked(downloadAndInstallNodeDef).mockImplementation(async (_fs, summary) => {
        installCount++;
        if (summary.namespace === 'compute') throw new Error('Install failed');
      });

      const fs = new InMemoryFileSystem();
      await expect(syncOfficialNodeDefs(fs, null)).resolves.not.toThrow();

      // All 10 namespaces should have been attempted
      expect(installCount).toBe(10);
    });

    it('filters out malformed lockfile keys (no slash) before passing to checkUpdatesRemote', async () => {
      const lockfileWithMalformed: LockfileData = {
        lockfileVersion: 1,
        resolvedAt: '2026-01-01T00:00:00Z',
        entries: {
          'compute/service': { version: '1.0.0', source: 'remote-official' },
          'malformed-key': { version: '1.0.0', source: 'remote-official' },
        },
      };

      vi.mocked(checkUpdatesRemote).mockResolvedValue([]);

      const fs = new InMemoryFileSystem();
      await syncOfficialNodeDefs(fs, lockfileWithMalformed);

      const [entries] = vi.mocked(checkUpdatesRemote).mock.calls[0];
      // Only the valid key should be passed
      expect(entries).toHaveLength(1);
      expect(entries[0]).toEqual({ namespace: 'compute', name: 'service' });
    });
  });
});
