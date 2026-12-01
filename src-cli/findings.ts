import type { Severity, Summary, ValidationFinding } from '@/core/validation/types';

/** A finding as it appears in the public JSON contract. */
export interface CliFinding {
  id: string;
  severity: Severity;
  message: string;
  file?: string;
  address?: string;
  suggestion?: string;
  /** The base project `file` belongs to; absent for this project's own files. */
  project?: string;
}

export function toCliFinding(f: ValidationFinding): CliFinding {
  const out: CliFinding = { id: f.ruleId, severity: f.severity, message: f.message };
  if (f.file !== undefined) out.file = f.file;
  if (f.address !== undefined) out.address = f.address;
  if (f.suggestion !== undefined) out.suggestion = f.suggestion;
  if (f.project !== undefined) out.project = f.project;
  return out;
}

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
