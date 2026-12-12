import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { useZoneDialogStore, zoneRowText, type ZoneDialogRequest } from '@/store/zoneDialogStore';

const answer = (choice: 'confirm' | 'decline') => useZoneDialogStore.getState().answer(choice);

/** The zone dialog's request, when there is one: a row per node whose zone changes, and its two buttons. */
export function ZoneMoveDialog() {
  const pending = useZoneDialogStore((s) => s.pending);
  // The closing dialog keeps its text while it animates out.
  const [shown, setShown] = useState<ZoneDialogRequest | null>(pending);
  if (pending && pending !== shown) setShown(pending);
  const request = pending ?? shown;

  return (
    // Cancel and Escape both close it. The confirm click answers first, so the decline after it finds nothing pending.
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && answer('decline')}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{request?.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <ul className="flex flex-col gap-1">
              {request?.rows.map((row) => (
                <li key={row.nodeId} data-testid="zone-dialog-row">
                  {zoneRowText(row)}
                </li>
              ))}
            </ul>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{request?.declineLabel}</AlertDialogCancel>
          <AlertDialogAction
            className="bg-primary text-primary-foreground hover:bg-primary-hover"
            onClick={() => answer('confirm')}
          >
            {request?.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
