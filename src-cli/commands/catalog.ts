import { nodeDefLayer, type NodeDef } from '@/types/nodeDefSchema';
import { openProject, type RegistrySource } from '../project';
import { CliError } from '../output';
import type { CommandSpec } from '../run';

const LAYERS = ['logical', 'deployment'] as const;

interface CatalogEntry {
  key: string;
  version: string;
  displayName: string;
  description: string;
  layer: 'logical' | 'deployment';
  tags: string[];
  args: { name: string; type: string; required: boolean; options?: string[]; default?: string | number | boolean; description?: string }[];
  ports: { name: string; direction: string; protocols: string[]; description?: string }[];
  source: RegistrySource;
  ai?: { context?: string; reviewHints?: string[] };
}

function toEntry(def: NodeDef, source: RegistrySource): CatalogEntry {
  const { metadata, spec } = def;
  const entry: CatalogEntry = {
    key: `${metadata.namespace}/${metadata.name}`,
    version: metadata.version,
    displayName: metadata.displayName,
    description: metadata.description,
    layer: nodeDefLayer(def),
    tags: metadata.tags ?? [],
    args: (spec.args ?? []).map((a) => ({
      name: a.name,
      type: a.type,
      required: a.required === true,
      ...(a.options !== undefined ? { options: a.options } : {}),
      ...(a.default !== undefined ? { default: a.default } : {}),
      ...(a.description !== undefined ? { description: a.description } : {}),
    })),
    ports: (spec.ports ?? []).map((p) => ({
      name: p.name,
      direction: p.direction,
      protocols: p.protocol,
      ...(p.description !== undefined ? { description: p.description } : {}),
    })),
    source,
  };
  if (spec.ai) {
    const ai = {
      ...(spec.ai.context !== undefined ? { context: spec.ai.context } : {}),
      ...(spec.ai.reviewHints !== undefined ? { reviewHints: spec.ai.reviewHints } : {}),
    };
    if (Object.keys(ai).length > 0) entry.ai = ai;
  }
  return entry;
}

function renderText(types: CatalogEntry[]): string {
  const lines: string[] = [];
  let namespace = '';
  for (const t of types) {
    const ns = t.key.split('/')[0];
    if (ns !== namespace) {
      if (lines.length > 0) lines.push('');
      lines.push(ns);
      namespace = ns;
    }
    lines.push(`${t.key}  ${t.version}  ${t.displayName}  [${t.source}]`);
  }
  return lines.join('\n');
}

export const catalogCommand: CommandSpec = {
  name: 'catalog',
  summary: 'List the node types available to the project',
  flags: [{ name: 'layer', takesValue: true, values: LAYERS }],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const layer = ctx.args.flags.layer as (typeof LAYERS)[number] | undefined;
    if (layer !== undefined && !LAYERS.includes(layer)) {
      throw new CliError('usage', `--layer must be one of: ${LAYERS.join(', ')}`);
    }
    const project = await openProject(ctx.root());
    const types = project.registry
      .list()
      .map((def) => {
        const key = `${def.metadata.namespace}/${def.metadata.name}`;
        return toEntry(def, project.registrySources.get(key) ?? 'builtin');
      })
      .filter((t) => layer === undefined || t.layer === layer)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return { result: { types }, text: renderText(types), exitCode: 0 };
  },
};
