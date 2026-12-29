import type { EngineError, EngineResult } from '@/core/graph/types';

/** The sentence for a refused job edit; undefined for any other error. */
export function jobRefusalText(error: EngineError): string | undefined {
  switch (error.code) {
    case 'JOB_NOT_FOUND':
      return `No job '${error.job}' on '${error.nodeId}'.`;
    case 'JOB_NAME_TAKEN':
      return `'${error.nodeId}' already has a job named '${error.job}'.`;
    case 'JOB_NAME_INVALID':
      return `'${error.job}' is not a valid job name: use lowercase letters, digits and hyphens, starting with a letter.`;
    case 'JOB_NOT_IMPLEMENTED':
      return `'${error.nodeId}' can't do a ${error.type} job: its type doesn't implement it.`;
    case 'JOB_MERGE_REFUSED':
      switch (error.reason) {
        case 'zone':
          return "A zone can't become a job.";
        case 'link':
          return "A box linked to another project can't become a job.";
        case 'ref':
          return "A subsystem can't become a job.";
        case 'has-jobs':
          return `'${error.nodeId}' does jobs of its own, so it can't become one.`;
        case 'same-node':
          return "A job can't move onto its own node.";
        case 'untyped':
          return 'This entry has no type to become a job.';
      }
      return undefined;
    case 'BASE_NODE_JOBS':
      return `'${error.nodeId}' comes from the base project, so its jobs can't be changed here.`;
    default:
      return undefined;
  }
}

/**
 * Why a combined-canvas edit was refused, for the two refusals the user can cause
 * from a panel; undefined for a success or any other result.
 */
export function refusalText(result: EngineResult): string | undefined {
  if (result.ok) return undefined;
  switch (result.error.code) {
    case 'BASE_ARG_REMOVAL':
      return `The base sets "${result.error.arg}" on this node, and this project cannot remove a single argument of the base.`;
    case 'BASE_NODE_POSITION':
      return "This node's position comes from the base and cannot be changed here.";
    case 'PATCH_REF_UNLOADED':
      return "This subsystem's patch file couldn't be loaded; fix it (see Issues) before editing here.";
    default:
      return jobRefusalText(result.error);
  }
}
