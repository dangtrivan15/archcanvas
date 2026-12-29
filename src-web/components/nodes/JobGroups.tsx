import type { JobGroupData } from '../canvas/jobHandles';
import { jobHandleId } from '../canvas/jobHandles';
import { PortHandles } from './NodeHandles';

/**
 * One labeled band per job. Each band holds its own handles, so ReactFlow measures them inside it
 * and an arrow can name the job it reaches.
 */
export function JobGroups({ groups }: { groups: JobGroupData[] }) {
  return (
    <>
      {groups.map((group) => (
        <div key={group.name} className="arch-node-job-group" data-testid="job-group" data-job={group.name}>
          <PortHandles
            type="target"
            ports={group.inbound}
            prefix={(port) => jobHandleId(group.name, 'target', port?.name)}
          />
          <div className="arch-node-job-label" data-testid="job-group-label" title={group.label}>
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
