import { useState } from 'react';
import { describeRetirement } from '@/core/graph/postgresCleanup';
import { acceptCleanup } from '@/store/postgresCleanup';
import { AlertTriangle, Info, OctagonX, RefreshCw, ShieldCheck } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { duration, ease } from '@/lib/motion';
import { useValidationStore } from '@/store/validationStore';
import { useSession } from '@/session';
import { revealNode } from '@/lib/revealNode';
import { useFileStore } from '@/store/fileStore';
import { useCombinedIssues, issueAction } from '@/store/combinedIssues';
import type { Severity, ValidationFinding } from '@/core/validation';

const SEVERITY_ORDER: Severity[] = ['error', 'critical', 'warning', 'info'];

const SEVERITY_CONFIG: Record<Severity, { label: string; tint: string; icon: typeof AlertTriangle }> = {
  error: { label: 'Errors', tint: 'bg-destructive/10 text-destructive', icon: OctagonX },
  critical: { label: 'Critical', tint: 'bg-destructive/10 text-destructive', icon: AlertTriangle },
  warning: { label: 'Warning', tint: 'bg-warning text-warning-foreground', icon: AlertTriangle },
  info: { label: 'Info', tint: 'bg-info text-info-foreground', icon: Info },
};

function groupBySeverity(findings: ValidationFinding[]): Record<Severity, ValidationFinding[]> {
  const groups: Record<Severity, ValidationFinding[]> = { error: [], critical: [], warning: [], info: [] };
  for (const f of findings) groups[f.severity].push(f);
  return groups;
}

function FindingRow({ finding }: { finding: ValidationFinding }) {
  const { tint, icon: Icon } = SEVERITY_CONFIG[finding.severity];
  const session = useSession();
  const clickable = finding.nodeId !== undefined;

  return (
    <div
      data-testid="validation-finding"
      onClick={clickable ? () => revealNode(session, finding.canvasId, finding.nodeId!) : undefined}
      className={`flex items-start gap-2 rounded p-2 text-xs ${clickable ? 'cursor-pointer hover:bg-accent/50' : ''}`}
    >
      <span className={`mt-0.5 flex-none rounded p-1 ${tint}`}>
        <Icon className="size-3" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-foreground">{finding.title}</div>
        <div className="mt-0.5 text-muted-foreground">{finding.message}</div>
        {finding.suggestion && (
          <div className="mt-1 text-muted-foreground italic">{finding.suggestion}</div>
        )}
      </div>
    </div>
  );
}

/** The issues of an extending project's combined view: composition, base, and this project's own load issues. */
function CombinedViewSection() {
  const extending = useFileStore((s) => !!s.project?.extends);
  const issues = useCombinedIssues();
  if (!extending || issues.length === 0) return null;
  // Errors first; each row is drawn at its own severity.
  const ordered = [...issues.filter((i) => i.severity === 'error'), ...issues.filter((i) => i.severity !== 'error')];
  return (
    <div className="p-2" data-testid="combined-issues">
      <div className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Combined view ({issues.length})
      </div>
      <div className="space-y-0.5">
        {ordered.map((issue, idx) => {
          const { tint, icon: Icon } = SEVERITY_CONFIG[issue.severity];
          return (
            <div
              key={`${issue.project}-${issue.file}-${issue.code}-${idx}`}
              data-testid="combined-issue"
              data-severity={issue.severity}
              className="flex items-start gap-2 rounded p-2 text-xs"
            >
              <span className={`mt-0.5 flex-none rounded p-1 ${tint}`}>
                <Icon className="size-3" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">
                  {issue.project}: {issue.message}
                </div>
                <div className="mt-0.5 break-all text-muted-foreground">{issue.file}</div>
                <div className="mt-1 text-muted-foreground italic">{issueAction(issue)}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CleanupReview() {
  const session = useSession();
  const cleanup = useValidationStore((s) => s.cleanup);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState<string>();
  if (!cleanup?.pending.length) return null;
  const button = 'rounded border border-border px-2 py-1 hover:bg-accent';
  return (
    <section className="space-y-2 border-b border-border p-3 text-xs" aria-label="Retired database fields">
      <p>Retired database and vector store fields ({cleanup.pending.length})</p>
      {reviewing ? (
        <>
          <p>This discards the listed values without choosing a technology. Arrows are kept.</p>
          <ul className="space-y-1 break-words">
            {cleanup.pending.map((item, index) => <li key={index}>{describeRetirement(item)}</li>)}
          </ul>
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button className={button} onClick={() => setReviewing(false)}>Cancel</button>
            <button className={button} onClick={async () => {
              const problem = await acceptCleanup(session, cleanup);
              if (problem) setError(problem);
              else setReviewing(false);
            }}>Remove retired fields</button>
          </div>
        </>
      ) : (
        <button className={button} onClick={() => { setError(undefined); setReviewing(true); }}>Review removals</button>
      )}
    </section>
  );
}

export function ValidationPanel() {
  const session = useSession();
  const report = useValidationStore((s) => s.report);
  const status = useValidationStore((s) => s.status);
  const prefersReduced = useReducedMotion();
  const ranAt = report?.ranAt;

  const findings = report?.findings ?? [];
  const groups = groupBySeverity(findings);
  const hasFindings = findings.length > 0;
  const combinedCount = useCombinedIssues().length;

  return (
    <div className="flex h-full flex-col" data-testid="validation-panel">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <h3 className="text-sm font-medium text-foreground">Validation</h3>
        <div className="flex items-center gap-2">
          {ranAt !== undefined && (
            // Re-keyed on every run: clicking Validate visibly re-checks even when the findings are unchanged.
            <motion.span
              key={ranAt}
              data-testid="validation-ran-at"
              className="text-[10px] text-muted-foreground"
              initial={prefersReduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: duration.normal, ease: ease.out }}
            >
              Checked {new Date(ranAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </motion.span>
          )}
          <button
            onClick={() => session.validation.getState().runValidation()}
            className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
          >
            <RefreshCw className={`size-3 ${status === 'running' ? 'animate-spin' : ''}`} />
            Validate
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto">
        <CleanupReview key={ranAt} />
        {!hasFindings && combinedCount === 0 ? (
          <div className="flex flex-col items-center gap-2 p-6 text-center text-xs text-muted-foreground">
            <ShieldCheck className="size-8 text-success-foreground" />
            <p>No findings — architecture looks clean.</p>
          </div>
        ) : hasFindings ? (
          <div className="p-2 space-y-3">
            {SEVERITY_ORDER.filter((s) => groups[s].length > 0).map((severity) => (
              <div key={severity}>
                <div className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {SEVERITY_CONFIG[severity].label} ({groups[severity].length})
                </div>
                <div className="space-y-0.5">
                  {groups[severity].map((finding, idx) => (
                    <FindingRow key={`${finding.ruleId}-${finding.nodeId ?? 'none'}-${idx}`} finding={finding} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="p-3 text-xs text-muted-foreground">No architecture findings.</p>
        )}
        <CombinedViewSection />
      </div>
    </div>
  );
}
