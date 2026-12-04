import type { EngineResult } from '@/core/graph/types';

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
    default:
      return undefined;
  }
}
