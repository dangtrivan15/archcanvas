import { openProject } from '../project';
import { CliError } from '../output';
import type { CommandSpec } from '../run';
import { requireDeployment } from './deployments';

export const crossingsCommand: CommandSpec = {
  name: 'crossings',
  summary: 'List the trust-zone crossings of one deployment',
  flags: [
    { name: 'deployment', takesValue: true },
    { name: 'unenforced', takesValue: false },
  ],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const name = ctx.args.flags.deployment;
    if (typeof name !== 'string' || name === '') throw new CliError('usage', '--deployment <name> is required');
    const unenforcedOnly = ctx.args.flags.unenforced === true;

    const project = await openProject(ctx.root());
    const analysis = requireDeployment(await project.loadModel(), name);

    const crossings = analysis.crossings
      .filter((c) => !unenforcedOnly || !c.enforced)
      .map((c) => ({
        from: c.from,
        to: c.to,
        ...(c.fromPort !== undefined ? { fromPort: c.fromPort } : {}),
        ...(c.toPort !== undefined ? { toPort: c.toPort } : {}),
        ...(c.protocol !== undefined ? { protocol: c.protocol } : {}),
        ...(c.fromZone !== undefined ? { fromZone: c.fromZone } : {}),
        ...(c.toZone !== undefined ? { toZone: c.toZone } : {}),
        ...(c.fromTrustZone !== undefined ? { fromTrustZone: c.fromTrustZone } : {}),
        ...(c.toTrustZone !== undefined ? { toTrustZone: c.toTrustZone } : {}),
        direction: c.direction,
        enforcedBy: c.enforcedBy,
        enforced: c.enforced,
      }))
      .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));

    const lines = crossings.map(
      (c) =>
        `${c.from} -> ${c.to}  ${c.direction}  ${c.enforced ? 'enforced' : 'UNENFORCED'}` +
        (c.enforcedBy.length > 0 ? `  by ${c.enforcedBy.map((e) => e.kind).join(', ')}` : ''),
    );
    return {
      result: { deployment: name, crossings },
      text: lines.join('\n') || `No crossings in deployment '${name}'`,
      exitCode: 0,
    };
  },
};
