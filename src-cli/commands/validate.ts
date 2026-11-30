import { validateArchitecture } from '@/core/validation/engine';
import { openProject } from '../project';
import type { CommandSpec } from '../run';

/** Walking skeleton: replaced by the full validate command later. */
export const validateCommand: CommandSpec = {
  name: 'validate',
  summary: 'Validate the project architecture',
  flags: [],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const project = await openProject(ctx.root());
    const findings: { id: string; severity: string; message: string; canvas: string; node?: string }[] = [];
    for (const [key, loaded] of project.project.canvases) {
      const report = validateArchitecture(loaded.data, project.registry, { canvasId: key });
      for (const f of report.findings) {
        findings.push({ id: f.ruleId, severity: f.severity, message: f.message, canvas: key, node: f.nodeId });
      }
    }
    const summary = { error: 0, critical: 0, warning: 0, info: 0 };
    for (const f of findings) {
      if (f.severity in summary) summary[f.severity as keyof typeof summary]++;
    }
    const failing = summary.error + summary.critical > 0;
    const text = findings.length
      ? findings.map((f) => `${f.severity} ${f.id} [${f.canvas}${f.node ? `/${f.node}` : ''}] ${f.message}`).join('\n')
      : 'No findings.';
    return { result: { findings, summary }, text, exitCode: failing ? 1 : 0 };
  },
};
