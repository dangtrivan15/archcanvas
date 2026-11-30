import { validateProject } from '@/core/overlay';
import { openProject } from '../project';
import { renderFindingsText, toCliFinding } from '../findings';
import type { CommandSpec } from '../run';

const THRESHOLDS = ['error', 'critical', 'warning'] as const;
type FailOn = (typeof THRESHOLDS)[number];

// Severities that trip each threshold; the order is error > critical > warning.
const FAILS: Record<FailOn, readonly string[]> = {
  error: ['error'],
  critical: ['error', 'critical'],
  warning: ['error', 'critical', 'warning'],
};

export const validateCommand: CommandSpec = {
  name: 'validate',
  summary: 'Validate the project and print findings',
  flags: [
    { name: 'require-projects', takesValue: false },
    { name: 'fail-on', takesValue: true, values: THRESHOLDS },
  ],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const failOn = (ctx.args.flags['fail-on'] as FailOn | undefined) ?? 'error';
    const requireProjects = ctx.args.flags['require-projects'] === true;

    const project = await openProject(ctx.root());
    const model = await project.loadModel();
    const { findings, summary } = await validateProject(model, {
      registry: project.registry,
      fs: project.fs,
      links: project.linkOptions(ctx.args.global, requireProjects, ctx.io.cwd),
      nodeDefIssues: project.nodeDefIssues,
    });

    const cli = findings.map(toCliFinding);
    const out = { error: summary.error, critical: summary.critical, warning: summary.warning, info: summary.info };
    const failing = cli.some((f) => FAILS[failOn].includes(f.severity));
    return {
      result: { findings: cli, summary: out },
      text: renderFindingsText(cli, summary),
      exitCode: failing ? 1 : 0,
    };
  },
};
