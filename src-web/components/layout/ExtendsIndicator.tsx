import { useFileStore } from '@/store/fileStore';
import { useUiStore } from '@/store/uiStore';
import { useCombinedIssues } from '@/store/combinedIssues';

/** Status bar item for an extending project: its base, and how many errors and warnings the combined view has. */
export function ExtendsIndicator() {
  const base = useFileStore((s) => s.extendsBase);
  const issues = useCombinedIssues();
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  const openValidationPanel = useUiStore((s) => s.openValidationPanel);

  return (
    <>
      <span data-testid="extends-indicator">extends {base}</span>
      {errors > 0 && (
        <button
          data-testid="extends-errors"
          onClick={openValidationPanel}
          className="rounded bg-red-500/15 px-1.5 py-0.5 text-red-500 font-medium hover:bg-red-500/25 transition-colors cursor-pointer"
        >
          {errors} combined view {errors === 1 ? 'error' : 'errors'}
        </button>
      )}
      {warnings > 0 && (
        <button
          data-testid="extends-warnings"
          onClick={openValidationPanel}
          className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-500 font-medium hover:bg-amber-500/25 transition-colors cursor-pointer"
        >
          {warnings} {errors > 0 ? '' : 'combined view '}{warnings === 1 ? 'warning' : 'warnings'}
        </button>
      )}
    </>
  );
}
