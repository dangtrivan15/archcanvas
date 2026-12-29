import { createPortal } from 'react-dom';
import { useSession, type Session } from '@/session';
import { popupParent, useGuest } from '@/guest';
import { useCanvasStore, type JobDrag } from '@/store/canvasStore';
import { viewOf } from '@/store/combinedCanvas';
import { jobLabel, jobsOf } from '@/core/graph/jobs';

const NO_TYPES = { resolve: () => undefined };

/** The label of the dragged job's group, read as the drag is drawn: nothing on the canvas changes while it goes on. */
function ghostLabel(session: Session, { nodeId, job }: JobDrag): string {
  const node = viewOf(session, session.navigation.getState().currentCanvasId)?.nodes?.find((n) => n.id === nodeId);
  const dragged = node && jobsOf(node).find((j) => j.name === job);
  return dragged ? jobLabel(dragged, session.types.getState().registry ?? NO_TYPES) : job;
}

/** The job being dragged off its group, drawn at the pointer as its group's label. */
export function JobDragGhost() {
  const session = useSession();
  const guest = useGuest();
  const drag = useCanvasStore((s) => s.jobDrag);
  if (!drag) return null;
  // Fixed in the pop-up parent, so placed from the guest's area: the window on the website, the box in an embed.
  const area = guest.rect();
  return createPortal(
    <div
      data-testid="job-drag-ghost"
      className="pointer-events-none fixed z-[9999] -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md bg-accent px-2.5 py-1 text-xs text-accent-foreground opacity-90 shadow-md"
      style={{ left: drag.x - area.left, top: drag.y - area.top }}
    >
      {ghostLabel(session, drag)}
    </div>,
    popupParent(guest),
  );
}
