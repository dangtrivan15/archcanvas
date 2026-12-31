import type { FileSystem } from '@/platform/fileSystem';
import type { LockfileData } from './lockfile';
import { downloadAndInstallNodeDef } from './installer';
import { browseRegistry, checkUpdatesRemote } from './remoteRegistry';
import { compareSemVer } from './version';

const OFFICIAL_NAMESPACES = [
  'compute', 'data', 'messaging', 'network', 'client',
  'integration', 'security', 'observability', 'ai', 'zone',
];
const UPDATE_BATCH = 50;

/** Hydrate the built-ins once. Official extras only join update checks after explicit installation. */
export async function syncOfficialNodeDefs(
  fs: FileSystem,
  lockfile: LockfileData | null,
  signal?: AbortSignal,
): Promise<boolean> {
  let anyDownloaded = false;
  const entries = Object.entries(lockfile?.entries ?? {}).flatMap(([key, entry]) => {
    const [namespace, name, extra] = key.split('/');
    return entry.source === 'remote-official' && namespace && name && extra === undefined
      ? [{ namespace, name }] : [];
  });

  if (!entries.some(entry => OFFICIAL_NAMESPACES.includes(entry.namespace))) {
    for (const namespace of OFFICIAL_NAMESPACES) {
      if (signal?.aborted) return anyDownloaded;
      try {
        const { items } = await browseRegistry({ namespace }, signal);
        for (const summary of items) {
          if (summary.namespace !== namespace || !summary.isOfficial) continue;
          const prior = lockfile?.entries[`${namespace}/${summary.name}`];
          if (prior && prior.source !== 'builtin') continue;
          try {
            await downloadAndInstallNodeDef(fs, summary, 'remote-official', signal);
            anyDownloaded = true;
          } catch {
            // One unavailable or conflicting definition must not stop the others.
          }
        }
      } catch {
        // Offline or unavailable namespace. Preserve installed copies.
      }
    }
  }

  for (let offset = 0; offset < entries.length; offset += UPDATE_BATCH) {
    if (signal?.aborted) break;
    const batch = entries.slice(offset, offset + UPDATE_BATCH);
    const updates = await checkUpdatesRemote(batch, signal).catch(() => []);
    for (const { namespace, name, latestVersion } of updates) {
      const installed = lockfile?.entries[`${namespace}/${name}`];
      if (installed?.source !== 'remote-official' || installed.version === latestVersion ||
          (compareSemVer(latestVersion, installed.version) ?? 1) <= 0) continue;
      try {
        await downloadAndInstallNodeDef(fs, { namespace, name, latestVer: latestVersion }, 'remote-official', signal);
        anyDownloaded = true;
      } catch {
        // Keep local copies available when a download fails.
      }
    }
  }
  return anyDownloaded;
}
