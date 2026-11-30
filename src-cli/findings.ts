import type { Severity, Summary, ValidationFinding } from '@/core/validation/types';

/** A finding as it appears in the public JSON contract. */
export interface CliFinding {
  id: string;
  severity: Severity;
  message: string;
  file?: string;
  address?: string;
  deployment?: string;
  suggestion?: string;
}

export function toCliFinding(f: ValidationFinding): CliFinding {
  const out: CliFinding = { id: f.ruleId, severity: f.severity, message: f.message };
  if (f.file !== undefined) out.file = f.file;
  if (f.address !== undefined) out.address = f.address;
  if (f.deployment !== undefined) out.deployment = f.deployment;
  if (f.suggestion !== undefined) out.suggestion = f.suggestion;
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
      const where = [f.file, f.address, f.deployment && `deployment ${f.deployment}`].filter(Boolean).join(' ');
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
