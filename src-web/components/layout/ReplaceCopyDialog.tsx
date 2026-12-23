import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { clockTime, relativeTime } from '@/lib/relativeTime';
import { useOpenStore } from '@/shell/openStore';

/**
 * A picked project that already has a copy here: Replace refreshes the newest copy, Keep both adds
 * another beside it, Cancel (or Escape) changes nothing. The copy that Replace overwrites is named by its
 * date, as Recent labels it: how long ago for a single copy, the clock time when there are several.
 */
export function ReplaceCopyDialog() {
  const pending = useOpenStore((s) => s.pendingReplace);
  const resolve = (choice: 'replace' | 'keep-both' | 'cancel') => void useOpenStore.getState().resolveReplace(choice);
  const count = pending?.existing.length ?? 0;
  const newest = pending?.existing[0].copiedAt ?? 0;
  const made = count > 1 ? clockTime(newest) : relativeTime(newest);

  return (
    <AlertDialog open={pending !== null}>
      <AlertDialogContent onEscapeKeyDown={() => resolve('cancel')}>
        <AlertDialogHeader>
          <AlertDialogTitle>Replace the copy of {pending?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {count > 1
              ? `There are ${count} copies. Replace updates the newest, made ${made}, to the folder you picked. Keep both keeps them and adds a new copy.`
              : `Replace updates the copy made ${made} to the folder you picked. Keep both keeps it and adds a new copy.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {/* A tap must reach Cancel: an iPad has no Escape. First in focus, since it changes nothing. */}
          <AlertDialogCancel onClick={() => resolve('cancel')}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="border border-border bg-background text-foreground hover:bg-accent"
            onClick={() => resolve('keep-both')}
          >
            Keep both
          </AlertDialogAction>
          <AlertDialogAction onClick={() => resolve('replace')}>Replace</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
