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
import { relativeTime } from '@/lib/relativeTime';
import { useFileStore } from '@/store/fileStore';

/**
 * A picked project that already has a copy here: Replace refreshes the newest copy, Keep both adds
 * another beside it. Escape changes nothing. The copy that Replace overwrites is named by its date.
 */
export function ReplaceCopyDialog() {
  const pending = useFileStore((s) => s.pendingReplace);
  const resolve = (choice: 'replace' | 'keep-both' | 'cancel') => void useFileStore.getState().resolveReplace(choice);
  const made = pending ? relativeTime(pending.existing[0].copiedAt) : '';
  const count = pending?.existing.length ?? 0;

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
          {/* First in focus: the choice that never overwrites. */}
          <AlertDialogCancel onClick={() => resolve('keep-both')}>Keep both</AlertDialogCancel>
          <AlertDialogAction onClick={() => resolve('replace')}>Replace</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
