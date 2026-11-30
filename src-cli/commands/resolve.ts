import { serializeCanvas } from '@/storage/yamlCodec';
import { openProject } from '../project';
import { CliError } from '../output';
import type { CommandSpec } from '../run';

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
    const entry = project.loadModel().index.canvases.get(name);
    if (!entry) {
      const known = [...project.view.provenance.keys()].sort().join(', ');
      throw new CliError('canvas-unknown', `No canvas '${name}' in the resolved project (known: ${known})`);
    }
    const content = entry.loaded.data;
    return { result: { canvas: name, content }, text: serializeCanvas(content).trimEnd(), exitCode: 0 };
  },
};
