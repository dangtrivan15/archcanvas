import { centreIn } from './drop';
import type { Box } from './types';

/**
 * The candidate a box dropped at `box` lands on: the last one in `candidates` whose box holds
 * `box`'s centre (edges count), as a later node is drawn over an earlier one.
 */
export function stackUnder(box: Box, candidates: readonly { id: string; box: Box }[]): string | undefined {
  for (let i = candidates.length - 1; i >= 0; i--) {
    if (centreIn(box, candidates[i].box)) return candidates[i].id;
  }
  return undefined;
}
