// ---------------------------------------------------------------------------
// NodeDef Update Checker
// Calls the registry's batch check-updates endpoint and returns a map of
// "namespace/name" → latestVersion for entries where a newer version exists.
// Errors propagate, so the caller can tell a failed check from "no updates".
// ---------------------------------------------------------------------------

import { checkUpdatesRemote } from './remoteRegistry';
import { compareSemVer } from './version';

/** Returns true iff latest is strictly greater than current by semver. Falls back to string inequality if either version isn't parseable. */
function isNewerVersion(latest: string, current: string): boolean {
  const cmp = compareSemVer(latest, current);
  return cmp === null ? latest !== current : cmp > 0;
}

/**
 * Check the community registry for available updates to the given installed NodeDefs.
 *
 * @param lockedVersions - Map of "namespace/name" → currently installed version
 * @param signal - Optional AbortSignal for cancellation
 * @returns Map of "namespace/name" → latestVersion (only entries with a newer version)
 * @throws when the registry can't be reached, answers with an error, or the check is aborted
 */
export async function checkNodeDefUpdates(
  lockedVersions: Map<string, string>,
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  if (lockedVersions.size === 0) return new Map();
  const entries = [...lockedVersions.keys()].map(key => {
    const [namespace, name] = key.split('/');
    return { namespace, name };
  });
  const results = await checkUpdatesRemote(entries, signal);
  const updates = new Map<string, string>();
  for (const { namespace, name, latestVersion } of results) {
    const key = `${namespace}/${name}`;
    const current = lockedVersions.get(key);
    if (current && isNewerVersion(latestVersion, current)) {
      updates.set(key, latestVersion);
    }
  }
  return updates;
}
