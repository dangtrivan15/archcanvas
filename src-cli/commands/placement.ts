import { formatAddress, isUnsafeId, parseAddress } from '@/core/overlay';
import { openProject } from '../project';
import { CliError } from '../output';
import type { CommandSpec } from '../run';

export const placementCommand: CommandSpec = {
  name: 'placement',
  summary: 'Show where an address is placed in every deployment',
  flags: [],
  positionals: { min: 1, max: 1 },
  async run(ctx) {
    const raw = ctx.args.positionals[0];
    const parsed = parseAddress(raw);
    // Ids containing ':', '/', '@' or whitespace are rejected by integrity checks, so no address can name one.
    if (!parsed || isUnsafeId(parsed.canvas) || (parsed.node !== undefined && isUnsafeId(parsed.node))) throw new CliError('address-invalid', `'${raw}' is not a valid address; use <canvas>:<node-id>`);
    let address = formatAddress(parsed);

    const project = await openProject(ctx.root());
    const model = await project.loadModel();

    if (parsed.node === undefined) {
      // A bare canvas name is accepted only as the scope of a ref node that points at it.
      const ref = [...model.index.nodes.values()].find((n) => n.childCanvas === parsed.canvas);
      if (!ref) {
        throw new CliError('address-unknown', `'${address}' is a canvas, not a node, and no ref node points at it; use <canvas>:<node-id>`);
      }
      address = ref.address;
    } else if (!model.index.nodes.has(address)) {
      throw new CliError('address-unknown', `No node at '${address}'; use <canvas>:<node-id>`);
    }

    const placements = model.deployments.map((d) => {
      const p = d.placements.get(address);
      return {
        deployment: d.loaded.name,
        ...(p?.zone !== undefined ? { zone: p.zone } : {}),
        ...(p?.trustZone !== undefined ? { trustZone: p.trustZone } : {}),
        ...(p?.trust !== undefined ? { trust: p.trust } : {}),
        via: p?.via ?? 'unplaced',
      };
    });

    const lines = placements.map((p) => `${p.deployment}  ${p.zone ?? '-'}  ${p.trust ?? '-'}  ${p.via}`);
    return {
      result: { address, placements },
      text: lines.join('\n') || `No deployments; '${address}' is not placed anywhere`,
      exitCode: 0,
    };
  },
};
