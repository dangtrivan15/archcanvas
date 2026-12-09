import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { PinError } from '@/storage/pins/pin';
import { updatePin, type UpdateResult } from '@/storage/pins/updatePin';
import { CliError } from '../output';
import { pinDeps, withTokenHint } from '../project';
import type { CommandSpec } from '../run';

const short = (rev: string) => rev.slice(0, 7);

function render(r: UpdateResult): string {
  if (r.from === undefined) return `${r.name}: pinned to ${short(r.to)} (${r.branch})`;
  if (!r.changed) return `${r.name} is already at the latest commit on ${r.branch} (${short(r.to)})`;
  return `${r.name}: ${short(r.from)} → ${short(r.to)} (${r.branch})`;
}

export const updateCommand: CommandSpec = {
  name: 'update',
  summary: 'Move a pinned project to the latest commit of its default branch',
  flags: [],
  positionals: { min: 1, max: 1 },
  async run(ctx) {
    const [name] = ctx.args.positionals;
    let result: UpdateResult;
    try {
      result = await updatePin(new NodeFileSystem(ctx.root()), name, pinDeps(ctx.io));
    } catch (e) {
      const err = withTokenHint(e);
      if (err instanceof PinError) {
        const code = err.kind === 'invalid' || err.kind === 'no-rev' ? 'pin-invalid' : 'pin-unreachable';
        throw new CliError(code, err.message);
      }
      throw err;
    }
    return { result, text: render(result), exitCode: 0 };
  },
};
