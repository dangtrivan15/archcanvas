import type { PointerEvent as ReactPointerEvent } from 'react';
import { useSession } from '@/session';
import { useProjectWritable } from '@/store/editGate';
import { useRegistryStore } from '@/store/registryStore';
import { useToolStore } from '@/store/toolStore';
import type { JobGroupData } from '../canvas/jobHandles';
import { jobHandleId } from '../canvas/jobHandles';
import { PortHandles } from './NodeHandles';

/** How far a press on a group label moves before it drags the job off. */
const DRAG_DISTANCE = 4;

/** Whether a job can be dragged off its group: the project can be written, its types are loaded, and Select is on. */
function useJobDragOffered(): boolean {
  const writable = useProjectWritable();
  const typesLoaded = useRegistryStore((s) => s.registry !== null);
  const selecting = useToolStore((s) => s.mode === 'select');
  return writable && typesLoaded && selecting;
}

/** Follows the press `down` until its pointer has moved `DRAG_DISTANCE` (then calls `start` with where it is) or is let go. */
function followPress(down: ReactPointerEvent, start: (x: number, y: number) => void): void {
  const doc = down.currentTarget.ownerDocument;
  const { pointerId, clientX, clientY } = down;
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId || Math.hypot(e.clientX - clientX, e.clientY - clientY) < DRAG_DISTANCE) return;
    stop();
    start(e.clientX, e.clientY);
  };
  const onEnd = (e: PointerEvent) => {
    if (e.pointerId === pointerId) stop();
  };
  const stop = () => {
    doc.removeEventListener('pointermove', onMove);
    doc.removeEventListener('pointerup', onEnd);
    doc.removeEventListener('pointercancel', onEnd);
  };
  doc.addEventListener('pointermove', onMove);
  doc.addEventListener('pointerup', onEnd);
  doc.addEventListener('pointercancel', onEnd);
}

/**
 * One labeled band per job. Each band holds its own handles, so ReactFlow measures them inside it
 * and an arrow can name the job it reaches. Where jobs can be edited, a label drags its job off
 * (ReactFlow neither drags the node nor pans from it); the canvas takes the drag from there.
 */
export function JobGroups({ nodeId, groups }: { nodeId: string; groups: JobGroupData[] }) {
  const session = useSession();
  const draggable = useJobDragOffered();
  const press = (job: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    followPress(e, (x, y) => session.canvas.getState().startJobDrag({ nodeId, job, x, y }));
  };
  return (
    <>
      {groups.map((group) => (
        <div key={group.name} className="arch-node-job-group" data-testid="job-group" data-job={group.name}>
          <PortHandles
            type="target"
            ports={group.inbound}
            prefix={(port) => jobHandleId(group.name, 'target', port?.name)}
          />
          <div
            className={draggable ? 'arch-node-job-label nodrag nopan' : 'arch-node-job-label'}
            data-testid="job-group-label"
            data-draggable={draggable ? 'true' : undefined}
            title={group.label}
            onPointerDown={draggable ? press(group.name) : undefined}
          >
            {group.label}
          </div>
          <PortHandles
            type="source"
            ports={group.outbound}
            prefix={(port) => jobHandleId(group.name, 'source', port?.name)}
          />
        </div>
      ))}
    </>
  );
}
