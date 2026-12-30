import { useId, useState } from 'react';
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
import { JOB_NAME_RE } from '@/types/schema';
import { useJobDialogStore, type JobDialogRequest } from '@/store/jobDialogStore';

/** Why `name` can't be a job name here, or undefined when it can. */
function nameProblem(name: string, taken: readonly string[]): string | undefined {
  if (!JOB_NAME_RE.test(name)) return 'Use lowercase letters, digits and hyphens, starting with a letter';
  if (taken.includes(name)) return `'${name}' is already used`;
  return undefined;
}

/** The job dialog's request, when there is one: its notes, a name field, and its two buttons. */
export function JobDialog() {
  const pending = useJobDialogStore((s) => s.pending);
  // The closing dialog keeps its text while it animates out.
  const [shown, setShown] = useState<JobDialogRequest | null>(pending);
  if (pending && pending !== shown) setShown(pending);
  const request = pending ?? shown;
  return (
    <AlertDialog open={pending !== null}>
      {request && <JobDialogBody key={request.title + request.proposed} request={request} />}
    </AlertDialog>
  );
}

function JobDialogBody({ request }: { request: JobDialogRequest }) {
  const session = useSession();
  const [name, setName] = useState(request.proposed);
  const problem = nameProblem(name, request.taken);
  const problemId = useId();
  // The cancel button and Escape both close it. The confirm click answers first, so the decline after it finds nothing pending.
  const decline = () => session.jobDialog.getState().answer({ choice: 'decline' });
  const confirm = () => session.jobDialog.getState().answer({ choice: 'confirm', name });
  return (
    <AlertDialogContent
      onEscapeKeyDown={decline}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{request.title}</AlertDialogTitle>
        <AlertDialogDescription asChild>
          <div className="flex flex-col gap-2">
            {request.notes.map((note) => (
              <p key={note} data-testid="job-dialog-note">
                {note}
              </p>
            ))}
            <label className="flex flex-col gap-1 text-sm">
              {request.nameLabel}
              <input
                className="rounded border bg-background px-2 py-1 text-foreground"
                value={name}
                autoFocus
                aria-invalid={problem !== undefined}
                aria-describedby={problem ? problemId : undefined}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && problem === undefined) confirm();
                }}
              />
            </label>
            {problem && (
              <p id={problemId} className="text-destructive text-sm">
                {problem}
              </p>
            )}
          </div>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel onClick={decline}>Cancel</AlertDialogCancel>
        <AlertDialogAction
          className="bg-primary text-primary-foreground hover:bg-primary-hover"
          disabled={problem !== undefined}
          onClick={confirm}
        >
          {request.confirmLabel}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
