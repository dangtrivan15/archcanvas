import { installNodeDefDetail, missingJobInstalls, REGISTRY_KEY } from '@/core/registry/installer';
import { browseRegistry, fetchNodeDefDetail } from '@/core/registry/remoteRegistry';
import { CliError } from '../output';
import { openProject } from '../project';
import type { CommandSpec } from '../run';

const community = { name: 'include-community', takesValue: false };

function checkKey(key: string): void {
  if (!REGISTRY_KEY.test(key)) throw new CliError('usage', `Expected namespace/name, got ${key}`);
}

function registryError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  return new CliError('registry', error instanceof Error ? error.message : String(error));
}

export const searchCommand: CommandSpec = {
  name: 'search',
  summary: 'Find official types [query] [--implements namespace/name] [--include-community]',
  flags: [community, { name: 'implements', takesValue: true }],
  positionals: { min: 0, max: 1 },
  async run({ args, io }) {
    const job = args.flags.implements as string | undefined;
    if (job !== undefined) checkKey(job);
    const types = [];
    let seen = 0;
    for (let page = 1; ; page++) {
      const { items, total } = await browseRegistry({
        q: args.positionals[0], implements: job, page, pageSize: 100, sort: 'name',
      }, undefined, io.fetch).catch(error => { throw registryError(error); });
      for (const item of items) {
        const isOfficial = item.isOfficial === true;
        if (!isOfficial && !args.flags['include-community']) continue;
        types.push({
          key: `${item.namespace}/${item.name}`, version: item.latestVer,
          description: item.description ?? '', isOfficial,
        });
      }
      seen += items.length;
      if (items.length === 0 || seen >= total) break;
    }
    const lines = types.map(t => `${t.key}  ${t.version}  [${t.isOfficial ? 'official' : 'community'}]  ${t.description}`.trimEnd());
    return { result: { types }, text: lines.join('\n') || 'No matching types.', exitCode: 0 };
  },
};

export const installCommand: CommandSpec = {
  name: 'install',
  summary: 'Install an official type <namespace/name> [--include-community]',
  flags: [community],
  positionals: { min: 1, max: 1 },
  async run({ args, io, root }) {
    const key = args.positionals[0];
    checkKey(key);
    const [namespace, name] = key.split('/');
    const dir = root();
    if (/[\\/]archcanvas[\\/]vendor[\\/]/.test(dir)) throw new CliError('usage', 'Cannot edit a downloaded base project');
    const project = await openProject(dir, args.global, io);
    try {
      const detail = await fetchNodeDefDetail(namespace, name, undefined, undefined, io.fetch);
      const isOfficial = detail.nodedef.isOfficial === true;
      if (!isOfficial && !args.flags['include-community']) {
        throw new CliError('community-opt-in', `${key} is not verified as official. Use --include-community to install it.`);
      }
      const version = detail.nodedef.latestVer;
      const def = await installNodeDefDetail(project.fs, { namespace, name, latestVer: version }, detail);
      const missingJobs = missingJobInstalls(def, project.registry, isOfficial);
      const text = [
        `Installed ${key}@${version} [${isOfficial ? 'official' : 'community'}]`,
        ...missingJobs.map(job => `Missing job type ${job.key}. Run ${job.command}`),
      ].join('\n');
      return { result: { key, version, isOfficial, missingJobs }, text, exitCode: 0 };
    } catch (error) {
      throw registryError(error);
    }
  },
};
