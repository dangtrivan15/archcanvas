import { openProject } from '../project';
import type { CommandSpec } from '../run';

export const zonesCommand: CommandSpec = {
  name: 'zones',
  summary: 'Show the zone tree and trust levels of the resolved project',
  flags: [],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const project = await openProject(ctx.root(), ctx.args.global, ctx.io.cwd);
    const { tree } = project.loadModel();

    const zones = [...tree.byPath.values()]
      .map((z) => ({
        path: z.path,
        ...(z.trust !== undefined ? { trust: z.trust } : {}),
        ...(z.type !== undefined ? { type: z.type } : {}),
        address: z.address,
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    // The chain ends with the opened project; its bases are what it extends.
    const extendsChain = project.view.chain.slice(0, -1).map((h) => h.name);
    const result = {
      extends: extendsChain,
      trustLevels: tree.trustLevels,
      ...(tree.defaultPath !== undefined ? { default: tree.defaultPath } : {}),
      zones,
    };

    const lines = zones.map((z) => `${z.path}  ${z.trust ?? '-'}  ${z.type ?? '-'}  ${z.address}`);
    const head = [
      ...(extendsChain.length > 0 ? [`extends: ${extendsChain.join(', ')}`] : []),
      ...(tree.trustLevels.length > 0 ? [`trust levels: ${tree.trustLevels.join(', ')}`] : []),
      ...(tree.defaultPath !== undefined ? [`default: ${tree.defaultPath}`] : []),
    ];
    return {
      result,
      text: zones.length > 0 ? [...head, ...lines].join('\n') : 'No zones',
      exitCode: 0,
    };
  },
};
