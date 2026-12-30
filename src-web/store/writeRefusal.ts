import type { EngineError, EngineResult } from '@/core/graph/types';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';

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
          return "A node linked to another project can't become a job.";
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

/** One plain sentence on why the engine refused a zone write; its own message for a code with no sentence here. */
export function writeRefusalText(result: EngineResult): string | undefined {
  if (result.ok) return undefined;
  const { error } = result;
  switch (error.code) {
    case 'BASE_NODE_POSITION':
      return "This node comes from the base project, so it can't be moved into or out of a zone here.";
    case 'BASE_CONTAINS_REPLACE':
      return 'This zone comes from the base project, so its members can only be added to here, not replaced.';
    case 'CANVAS_READ_ONLY':
      return 'This canvas is read-only.';
    case 'PROJECT_VIEW_ONLY':
      return VIEW_ONLY_TEXT;
    default:
      return jobRefusalText(error) ?? ('message' in error && typeof error.message === 'string' ? error.message : error.code);
  }
}
