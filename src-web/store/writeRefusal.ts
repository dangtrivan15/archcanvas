import type { EngineResult } from '@/core/graph/types';
import { jobRefusalText } from '@/components/panels/refusalText';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';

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
