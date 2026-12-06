import type { NodeDef } from '@/types';
import type { LockfileData, LockfileEntry } from './lockfile';
import {
  compareSemVer,
  parseSemVer,
  versionSatisfies,
  type TypeRef,
} from './version';

export type ResolveResult = {
  nodeDef: NodeDef | undefined;
  versionMatch: boolean;
  locked?: LockfileEntry;
};

export interface NodeDefRegistry {
  resolve(type: string): NodeDef | undefined;
  resolveVersioned(typeRef: TypeRef): ResolveResult;
  list(): NodeDef[];
  search(query: string): NodeDef[];
  listByNamespace(namespace: string): NodeDef[];
}

export function createRegistry(
  builtins: Map<string, NodeDef>,
  authored: Map<string, NodeDef>,
  lockfile?: LockfileData | null,
  remoteOfficial?: Map<string, NodeDef>,
  remoteInstalled?: Map<string, NodeDef>,
): { registry: NodeDefRegistry; warnings: string[] } {
  const warnings: string[] = [];

  for (const key of authored.keys()) {
    if (remoteInstalled?.has(key)) {
      warnings.push(
        `NodeDef '${key}' overridden by project-local definition (shadows community install)`,
      );
    } else if (remoteOfficial?.has(key)) {
      warnings.push(
        `NodeDef '${key}' overridden by project-local definition (shadows official registry version)`,
      );
    } else if (builtins.has(key)) {
      warnings.push(
        `NodeDef '${key}' overridden by project-local definition (shadows builtin)`,
      );
    }
  }

  for (const key of remoteInstalled?.keys() ?? []) {
    if (authored.has(key)) continue;
    if (remoteOfficial?.has(key)) {
      warnings.push(
        `NodeDef '${key}' overridden by community install (shadows official registry version)`,
      );
    } else if (builtins.has(key)) {
      warnings.push(
        `NodeDef '${key}' overridden by community install (shadows builtin)`,
      );
    }
  }

  /** The downloaded official copy, unless the fallback has a strictly higher valid semver. */
  function officialOrFallback(typeKey: string): NodeDef | undefined {
    const official = remoteOfficial?.get(typeKey);
    const fallback = builtins.get(typeKey);
    if (!official || !fallback) return official ?? fallback;
    const cmp = compareSemVer(fallback.metadata.version, official.metadata.version);
    return cmp !== null && cmp > 0 ? fallback : official;
  }

  function resolveByKey(typeKey: string): NodeDef | undefined {
    return authored.get(typeKey) ?? remoteInstalled?.get(typeKey) ?? officialOrFallback(typeKey);
  }

  function resolve(type: string): NodeDef | undefined {
    // Support version-qualified type strings transparently
    const atIdx = type.indexOf('@');
    const typeKey = atIdx === -1 ? type : type.substring(0, atIdx);
    return resolveByKey(typeKey);
  }

  function resolveVersioned(typeRef: TypeRef): ResolveResult {
    const nodeDef = resolveByKey(typeRef.typeKey);
    if (!nodeDef) return { nodeDef: undefined, versionMatch: false };

    const locked = lockfile?.entries[typeRef.typeKey];

    if (!typeRef.constraint) {
      // No version constraint — always matches
      return { nodeDef, versionMatch: true, locked };
    }

    const actual = parseSemVer(nodeDef.metadata.version);
    if (!actual) {
      // Version field isn't valid semver — can't check, assume match
      return { nodeDef, versionMatch: true, locked };
    }

    const match = versionSatisfies(actual, typeRef.constraint);
    return { nodeDef, versionMatch: match, locked };
  }

  function allNodeDefs(): NodeDef[] {
    // Build from lowest-to-highest priority so that last write wins:
    // builtins (lowest) → remoteOfficial → remoteInstalled → authored (highest)
    const merged = new Map(builtins);
    for (const key of (remoteOfficial?.keys() ?? [])) merged.set(key, officialOrFallback(key)!);
    for (const [key, def] of (remoteInstalled ?? [])) merged.set(key, def);
    for (const [key, def] of authored) merged.set(key, def);
    return Array.from(merged.values());
  }

  function list(): NodeDef[] {
    return allNodeDefs();
  }

  function search(query: string): NodeDef[] {
    const q = query.toLowerCase();
    return allNodeDefs().filter((def) => {
      const { name, displayName, description } = def.metadata;
      const tags = def.metadata.tags ?? [];
      return (
        name.toLowerCase().includes(q) ||
        displayName.toLowerCase().includes(q) ||
        description.toLowerCase().includes(q) ||
        tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }

  function listByNamespace(namespace: string): NodeDef[] {
    return allNodeDefs().filter((def) => def.metadata.namespace === namespace);
  }

  return {
    registry: { resolve, resolveVersioned, list, search, listByNamespace },
    warnings,
  };
}
