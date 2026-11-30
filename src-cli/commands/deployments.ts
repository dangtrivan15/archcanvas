import type { ProjectModel } from '@/core/overlay';
import { integrityFinding } from '@/core/validation/integrityFinding';
import { openProject } from '../project';
import { toCliFinding, type CliFinding } from '../findings';
import { CliError } from '../output';
import type { CommandSpec } from '../run';

/** The model's load issue for a deployment file that was skipped, as a CLI finding. */
export function skippedFindings(model: ProjectModel): { name: string; file: string; finding: CliFinding }[] {
  return model.loadIssues
    .filter((i) => i.deployment !== undefined)
    .map((i) => ({
      name: i.deployment as string,
      file: i.file,
      finding: toCliFinding(
        integrityFinding(i.code, 'error', i.message, { file: i.file, address: i.address, deployment: i.deployment }),
      ),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The loaded analysis for `name`, or a CliError that says why there is none. */
export function requireDeployment(model: ProjectModel, name: string) {
  const found = model.deployments.find((d) => d.loaded.name === name);
  if (found) return found;
  const skipped = skippedFindings(model).find((s) => s.name === name);
  if (skipped) throw new CliError('deployment-unloadable', `Deployment '${name}' could not be loaded: ${skipped.finding.message}`);
  const known = model.deployments.map((d) => d.loaded.name).join(', ') || 'none';
  throw new CliError('deployment-unknown', `No deployment named '${name}' (loaded: ${known})`);
}

export const deploymentsCommand: CommandSpec = {
  name: 'deployments',
  summary: 'List deployments, their zones and trust levels',
  flags: [],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const project = await openProject(ctx.root());
    const model = await project.loadModel();

    const deployments = model.deployments.map((d) => {
      const { name, filePath, data } = d.loaded;
      const zones = [...d.tree.byPath.values()]
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((z) => ({
          path: z.path,
          ...(z.trust !== undefined ? { trust: z.trust } : {}),
          ...(z.type !== undefined ? { type: z.type } : {}),
        }));
      return {
        name,
        file: filePath,
        ...(data.description !== undefined ? { description: data.description } : {}),
        trustLevels: data.trustLevels ?? [],
        ...(data.default !== undefined ? { default: data.default } : {}),
        zones,
      };
    });
    const skipped = skippedFindings(model);

    const lines = deployments.map(
      (d) => `${d.name}  ${d.file}  zones: ${d.zones.length}  trust: ${d.trustLevels.join(' < ') || '-'}`,
    );
    for (const s of skipped) lines.push(`${s.name}  ${s.file}  SKIPPED: ${s.finding.message}`);
    return { result: { deployments, skipped }, text: lines.join('\n') || 'No deployments', exitCode: 0 };
  },
};
