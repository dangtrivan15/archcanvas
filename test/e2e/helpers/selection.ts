import type { Page } from '@playwright/test';

const CANVAS = '[data-testid="main-canvas"]';

/**
 * The main canvas's selected nodes, sorted, as each side holds them. They must agree:
 * - `reactFlow`: ReactFlow's own selection, which a drag and the arrow keys move, and which the
 *   box round a selection is drawn round;
 * - `store`: the app's selection store, which every node renders from.
 */
export async function selectedBy(page: Page): Promise<{ reactFlow: string[]; store: string[] }> {
  const ids = (selector: string) =>
    page
      .locator(`${CANVAS} ${selector}`)
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? '').sort());
  return {
    reactFlow: await ids('.react-flow__node.selected'),
    store: await ids('.react-flow__node:has(> .arch-node.selected)'),
  };
}
