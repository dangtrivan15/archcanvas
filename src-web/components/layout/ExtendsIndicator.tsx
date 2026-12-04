import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';
import { useUiStore } from '@/store/uiStore';
import { useCombinedIssues } from '@/store/combinedIssues';
import { canChangeBaseFolder, changeBaseFolder } from '@/lib/baseCommands';

/** Status bar item for an extending project: its base, and how many errors and warnings the combined view has. */
export function ExtendsIndicator() {
  const base = useFileStore((s) => s.extendsBase);
  const issues = useCombinedIssues();
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  const openValidationPanel = useUiStore((s) => s.openValidationPanel);
  useBaseStore((s) => s.declaredPath); // re-evaluates the check below when the base is declared differently
  const changeable = canChangeBaseFolder();

  return (
    <>
      {changeable ? (
        <button
          data-testid="extends-indicator"
          title="Change base folder…"
          onClick={() => void changeBaseFolder()}
          className="rounded px-1.5 py-0.5 hover:bg-accent/50 transition-colors cursor-pointer"
        >
          extends {base}
        </button>
      ) : (
        <span data-testid="extends-indicator">extends {base}</span>
      )}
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
