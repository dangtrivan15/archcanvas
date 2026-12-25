import type { Severity, ValidationFinding } from './types';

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
