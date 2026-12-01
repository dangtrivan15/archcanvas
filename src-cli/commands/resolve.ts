import { serializeCanvas } from '@/storage/yamlCodec';
import { PATH_FIELDS } from '@/storage/patch';
import { edgeKeyOf, formatAddress, type ProjectModel } from '@/core/overlay';
import type { EdgeEndpoint } from '@/types';
import { openProject } from '../project';
import { CliError } from '../output';
import type { CommandSpec } from '../run';

/** A path-bearing value a base project wrote; `address` is a node address, an edge key or the canvas name. */
interface PathOrigin {
  address: string;
  field: string;
  /** The base's name under `projects:` in the project that extends it, as `crossings` tags it. */
  project: string;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const present = (v: unknown) => v !== undefined && v !== null;

/**
 * Spec rule 7: every path value on `canvas` that a base wrote. A relative path
 * resolves against the folder of the project that wrote it, so a reader needs
 * the origin to find the file. Entity codeRefs are left out: they have no owner yet.
 */
function pathOriginsOf(model: ProjectModel, canvas: string): PathOrigin[] {
  const { view, index } = model;
  const prov = view.provenance.get(canvas);
  const content = index.canvases.get(canvas)?.loaded.data;
  if (!prov || !content) return [];
  const out: PathOrigin[] = [];
  const add = (address: string, field: string, project: string | undefined, value: unknown) => {
    if (project !== undefined && project !== view.self && present(value)) out.push({ address, field, project });
  };

  for (const node of content.nodes ?? []) {
    const owners = prov.pathFields.get(node.id);
    for (const field of PATH_FIELDS) {
      add(formatAddress({ canvas, node: node.id }), field, owners?.get(field), (node as Record<string, unknown>)[field]);
    }
  }
  const end = (e: EdgeEndpoint) => index.resolveEndpoint(canvas, e.node) ?? formatAddress({ canvas, node: e.node });
  for (const edge of content.edges ?? []) {
    const owner = prov.edgePathFields.get(edgeKeyOf(edge.from.node, edge.from.port, edge.to.node, edge.to.port));
    add(edgeKeyOf(end(edge.from), edge.from.port, end(edge.to), edge.to.port), 'enforcedBy', owner, edge.enforcedBy);
  }
  add(canvas, 'codeRefs', prov.rootPathFields.get('codeRefs'), content.codeRefs);

  return out.sort((a, b) => cmp(a.address, b.address) || cmp(a.field, b.field));
}

/** One comment line per origin, kept to one line so the canvas below still parses. */
function originComment(origins: PathOrigin[]): string {
  const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ');
  return origins.map((o) => `# ${oneLine(o.address)} ${o.field}: from project '${oneLine(o.project)}'\n`).join('');
}

/** The canonical canvas name is the file name without `.yaml`, as the resolved view keys it. */
export const resolveCommand: CommandSpec = {
  name: 'resolve',
  summary: 'Print the resolved canvas as YAML (the root by default)',
  flags: [{ name: 'canvas', takesValue: true }],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const asked = ctx.args.flags.canvas;
    const name = typeof asked === 'string' ? asked.replace(/\.yaml$/, '') : 'main';

    const project = await openProject(ctx.root(), ctx.args.global, ctx.io.cwd);
    const model = project.loadModel();
    const entry = model.index.canvases.get(name);
    if (!entry) {
      const known = [...project.view.provenance.keys()].sort().join(', ');
      throw new CliError('canvas-unknown', `No canvas '${name}' in the resolved project (known: ${known})`);
    }
    const content = entry.loaded.data;
    const pathOrigins = pathOriginsOf(model, name);
    const text = originComment(pathOrigins) + serializeCanvas(content).trimEnd();
    return { result: { canvas: name, content, pathOrigins }, text, exitCode: 0 };
  },
};
