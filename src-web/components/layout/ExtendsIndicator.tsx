import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';
import { useUiStore } from '@/store/uiStore';
import { useCombinedIssues } from '@/store/combinedIssues';
import { canChangeBaseFolder, changeBaseFolder } from '@/lib/baseCommands';

/** Status bar item for an extending project: its base, and how many issues the combined view has. */
export function ExtendsIndicator() {
  const base = useFileStore((s) => s.extendsBase);
  const issues = useCombinedIssues();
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
      {issues.length > 0 && (
        <button
          data-testid="extends-issues"
          onClick={openValidationPanel}
          className="rounded bg-red-500/15 px-1.5 py-0.5 text-red-500 font-medium hover:bg-red-500/25 transition-colors cursor-pointer"
        >
          {issues.length} combined view {issues.length === 1 ? 'issue' : 'issues'}
        </button>
      )}
    </>
  );
}
