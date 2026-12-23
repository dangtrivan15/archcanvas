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
import { useSession } from '@/session';
import { useZoneDialogStore, zoneRowText, type ZoneDialogRequest, type ZoneDialogRow } from '@/store/zoneDialogStore';

/** A new node comes from no zone: only where it would go, and the trust it would be under there. */
const createRowText = ({ nodeName, toName, trustAfter }: ZoneDialogRow) =>
  trustAfter === undefined ? `${nodeName} → ${toName}` : `${nodeName} → ${toName} · trust: ${trustAfter}`;

/**
 * The zone dialog's request, when there is one: a row per node whose zone changes (or, for new nodes,
 * would change), and its two buttons.
 */
export function ZoneMoveDialog() {
  const session = useSession();
  const answer = (choice: 'confirm' | 'decline') => session.zoneDialog.getState().answer(choice);
  const pending = useZoneDialogStore((s) => s.pending);
  // The closing dialog keeps its text while it animates out.
  const [shown, setShown] = useState<ZoneDialogRequest | null>(pending);
  if (pending && pending !== shown) setShown(pending);
  const request = pending ?? shown;

  return (
    // The decline button and Escape both close it. The confirm click answers first, so the decline after it finds nothing pending.
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && answer('decline')}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{request?.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-2">
              <ul className="flex flex-col gap-1">
                {request?.rows.map((row) => (
                  <li key={row.nodeId} data-testid="zone-dialog-row">
                    {request.kind === 'create' ? createRowText(row) : zoneRowText(row)}
                  </li>
                ))}
              </ul>
              {request?.kind === 'create' && (
                <p>
                  Keep outside still creates {request.rows.length === 1 ? 'it' : 'them'}, at the nearest free spot
                  outside every zone.
                </p>
              )}
            </div>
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
