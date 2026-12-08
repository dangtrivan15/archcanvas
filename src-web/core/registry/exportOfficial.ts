import type { NodeDef } from '@/types/nodeDefSchema';

export type OfficialEntry = {
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  tags: string[];
  version: string;
  blob: Record<string, unknown>;
};

/** Plain JSON copy of a def: drops `undefined` values, as the registry stores JSONB. */
function toPlainJson(def: NodeDef): Record<string, unknown> {
  return JSON.parse(JSON.stringify(def)) as Record<string, unknown>;
}

/** The registry's seed entries for a set of node types, sorted by namespace then name. */
export function exportOfficialNodeDefs(defs: NodeDef[]): OfficialEntry[] {
  return defs
    .map((def): OfficialEntry => {
      const m = def.metadata;
      return {
        namespace: m.namespace,
        name: m.name,
        displayName: m.displayName,
        description: m.description ?? '',
        tags: m.tags ?? [],
        version: m.version,
        blob: toPlainJson(def),
      };
    })
    .sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
}
