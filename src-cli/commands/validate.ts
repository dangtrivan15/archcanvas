import { validateProject } from '@/core/overlay';
import { SEVERITY_ORDER } from '@/core/validation/engine';
import type { Severity } from '@/core/validation/types';
import { openProject } from '../project';
import { toCliFinding } from '@/core/validation/cliFinding';
import { renderFindingsText } from '../findings';
import type { CommandSpec } from '../run';

const THRESHOLDS = ['error', 'critical', 'warning'] as const;
type FailOn = (typeof THRESHOLDS)[number];
const FLOORS = ['error', 'critical', 'warning', 'info'] as const satisfies readonly Severity[];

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
    { name: 'min-severity', takesValue: true, values: FLOORS },
  ],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const failOn = (ctx.args.flags['fail-on'] as FailOn | undefined) ?? 'error';
    const minSeverity = (ctx.args.flags['min-severity'] as Severity | undefined) ?? 'info';
    const requireProjects = ctx.args.flags['require-projects'] === true;

    const project = await openProject(ctx.root(), ctx.args.global, ctx.io);
    const model = await project.loadModel();
    const { findings, summary } = await validateProject(model, {
      registry: project.registry,
      links: project.linkOptions(requireProjects),
      nodeDefIssues: project.nodeDefIssues,
      nodeDefWarnings: project.nodeDefWarnings,
      baseNodeDefProblems: project.baseNodeDefProblems,
      skippedLinks: project.skippedLinks,
    });

    const cli = findings.map(toCliFinding);
    const out = { error: summary.error, critical: summary.critical, warning: summary.warning, info: summary.info };
    const failing = cli.some((f) => FAILS[failOn].includes(f.severity));
    // A display floor only: the summary and the exit code still count every finding.
    const shown = cli.filter((f) => SEVERITY_ORDER[f.severity] <= SEVERITY_ORDER[minSeverity]);
    return {
      result: { findings: shown, summary: out },
      text: renderFindingsText(shown, summary),
      exitCode: failing ? 1 : 0,
    };
  },
};
