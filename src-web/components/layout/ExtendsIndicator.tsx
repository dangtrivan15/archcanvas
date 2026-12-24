import { useFileStore } from '@/store/fileStore';
import { useProjectWritable } from '@/store/editGate';
import { useUiStore } from '@/store/uiStore';
import { useCombinedIssues } from '@/store/combinedIssues';
import { declaredBaseEntry, useBaseStore } from '@/store/baseStore';
import { parsePin, parsePinTarget } from '@/storage/pins/pin';
import { updatePinnedProject, viewBaseOnGitHub } from '@/lib/baseCommands';
import { useSession } from '@/session';
import { useGuest } from '@/guest';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

/** The label of the base and, when its pin names a commit, the short commit; a menu only for a git pin. */
function usePinLabel(): { label: string; isPin: boolean } {
  const project = useFileStore((s) => s.project);
  const base = useFileStore((s) => s.extendsBase);
  if (!project || !base) return { label: `extends ${base}`, isPin: false };
  const entry = declaredBaseEntry(project);
  try {
    return { label: `extends ${base} @${parsePin(base, entry).rev.slice(0, 7)}`, isPin: true };
  } catch {
    // An entry without a rev is still a pin; any other failure leaves the plain label.
  }
  try {
    parsePinTarget(base, entry);
    return { label: `extends ${base}`, isPin: true };
  } catch {
    return { label: `extends ${base}`, isPin: false };
  }
}

/** Status bar item for an extending project: its base, and how many errors and warnings the combined view has. */
export function ExtendsIndicator() {
  const session = useSession();
  const guest = useGuest();
  const base = useFileStore((s) => s.extendsBase);
  const issues = useCombinedIssues();
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  const openValidationPanel = useUiStore((s) => s.openValidationPanel);
  const { label: pinLabel, isPin } = usePinLabel();
  const writable = useProjectWritable();
  const notSaved = useBaseStore((s) => s.status === 'not-saved');
  const label = notSaved ? `${pinLabel} (not saved with this copy)` : pinLabel;

  return (
    <>
      {isPin && base ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="extends-indicator"
              className="cursor-pointer rounded hover:bg-foreground/10 transition-colors"
            >
              {label}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">
            {writable && (
              <DropdownMenuItem onSelect={() => void updatePinnedProject(session, base)}>Update to latest</DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => viewBaseOnGitHub(session, guest.openExternal)}>View on GitHub</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span data-testid="extends-indicator">{label}</span>
      )}
      {errors > 0 && (
        <button
          data-testid="extends-errors"
          onClick={openValidationPanel}
          className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive font-medium hover:ring-1 hover:ring-inset hover:ring-current transition-colors cursor-pointer"
        >
          {errors} combined view {errors === 1 ? 'error' : 'errors'}
        </button>
      )}
      {warnings > 0 && (
        <button
          data-testid="extends-warnings"
          onClick={openValidationPanel}
          className="rounded bg-warning px-1.5 py-0.5 text-warning-foreground font-medium hover:ring-1 hover:ring-inset hover:ring-current transition-colors cursor-pointer"
        >
          {warnings} {errors > 0 ? '' : 'combined view '}{warnings === 1 ? 'warning' : 'warnings'}
        </button>
      )}
    </>
  );
}
