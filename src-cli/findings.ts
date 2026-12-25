import type { CliFinding } from '@/core/validation/cliFinding';
import type { Severity, Summary } from '@/core/validation/types';

const ORDER: Severity[] = ['error', 'critical', 'warning', 'info'];

export function renderFindingsText(findings: CliFinding[], summary: Summary): string {
  const lines: string[] = [];
  for (const sev of ORDER) {
    const group = findings.filter((f) => f.severity === sev);
    if (group.length === 0) continue;
    lines.push(`${sev} (${group.length})`);
    for (const f of group) {
      const at = [f.file, f.address].filter(Boolean).join(' ');
      const where = f.project !== undefined ? `project ${f.project}${at ? `: ${at}` : ''}` : at;
      lines.push(`  ${f.id}${where ? ` [${where}]` : ''}: ${f.message}`);
      if (f.suggestion) lines.push(`    suggestion: ${f.suggestion}`);
    }
    lines.push('');
  }
  lines.push(
    `Summary: ${summary.error} error, ${summary.critical} critical, ${summary.warning} warning, ${summary.info} info`,
  );
  return lines.join('\n');
}
