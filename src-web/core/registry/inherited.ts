import type { NodeDef } from '@/types';
import { compareSemVer } from './version';

/** True when a downloaded official copy loses to the fallback: both versions parse and the fallback is strictly higher. */
export function fallbackBeatsOfficial(official: NodeDef, fallback: NodeDef): boolean {
  const cmp = compareSemVer(fallback.metadata.version, official.metadata.version);
  return cmp !== null && cmp > 0;
}

/**
 * One base's types, lowest tier first. Its official copies compete with the built-ins under the same rule
 * `createRegistry` applies; its installed and authored types win outright.
 */
export function mergeBaseTiers(
  builtins: Map<string, NodeDef>,
  tiers: { official: Map<string, NodeDef>; installed: Map<string, NodeDef>; authored: Map<string, NodeDef> },
): Map<string, NodeDef> {
  const official = new Map<string, NodeDef>();
  for (const [key, def] of tiers.official) {
    const builtin = builtins.get(key);
    if (!builtin || !fallbackBeatsOfficial(def, builtin)) official.set(key, def);
  }
  return new Map([...official, ...tiers.installed, ...tiers.authored]);
}
