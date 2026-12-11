import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fixtureRepos, test } from './helpers/githubRoute';
import { openMemoryProject } from './helpers/memoryProject';

const GROUP = resolve(import.meta.dirname, '../fixtures/format-v1/extends');
const MAIN = resolve(GROUP, 'cluster/.archcanvas/main.yaml');
const CANVAS = '[data-testid="main-canvas"]';
const node = (page: Page, id: string) => page.locator(`${CANVAS} .react-flow__node[data-id="${id}"]`);

/** The viewport transform; it changes on every frame of a fit tween. */
const viewportTransform = (page: Page) =>
  page.evaluate(
    (canvas) => document.querySelector<HTMLElement>(`${canvas} .react-flow__viewport`)?.style.transform ?? '',
    CANVAS,
  );

// The base-loading banner sits above the canvas and leaves when the base is ready, which is the
// same moment the canvas re-fits for the combined view. The fit must see the canvas at its final
// height, so the diagram ends up centred rather than framed high.
test('the combined view is centred after the base-loading banner leaves', async ({ page, github }) => {
  github.serve(fixtureRepos({ extends: GROUP }));
  // Records whether a "Downloading…"/"Loading…" banner was ever in the document: proof that it
  // showed and then left, rather than never appearing.
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__baseBannerSeen__ = false;
    new MutationObserver(() => {
      if (w.__baseBannerSeen__) return;
      for (const el of document.querySelectorAll('[role="status"]')) {
        if (/Downloading|Loading/.test(el.textContent ?? '')) {
          w.__baseBannerSeen__ = true;
          return;
        }
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto('/');
  await openMemoryProject(page, { '.archcanvas/main.yaml': readFileSync(MAIN, 'utf-8') }, 'cluster');
  await expect(node(page, 'api')).toBeVisible();

  // The fit tween has finished once the transform holds still across reads spanning 600 ms:
  // longer than the 500 ms safety timer that may still be about to start it.
  const reads: string[] = [];
  await expect
    .poll(
      async () => {
        reads.push(await viewportTransform(page));
        const last = reads.slice(-7);
        return last.length === 7 && last[0] !== '' && last.every((t) => t === last[0]);
      },
      { intervals: [100], timeout: 10_000 },
    )
    .toBe(true);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expect(await page.evaluate(() => (window as any).__baseBannerSeen__)).toBe(true);
  await expect(page.getByRole('status').filter({ hasText: /Downloading|Loading/ })).toHaveCount(0);

  const offset = await page.evaluate((canvas) => {
    const pane = document.querySelector(`${canvas} .react-flow`)!.getBoundingClientRect();
    // The first match is the main canvas's own layer, not a subsystem preview's inside a node.
    const layer = document.querySelector(`${canvas} .react-flow__nodes`)!;
    const boxes = [...layer.children].filter((n) => n.classList.contains('react-flow__node')).map((n) =>
      n.getBoundingClientRect(),
    );
    const left = Math.min(...boxes.map((b) => b.left));
    const right = Math.max(...boxes.map((b) => b.right));
    const top = Math.min(...boxes.map((b) => b.top));
    const bottom = Math.max(...boxes.map((b) => b.bottom));
    return {
      x: (left + right) / 2 - (pane.left + pane.right) / 2,
      y: (top + bottom) / 2 - (pane.top + pane.bottom) / 2,
    };
  }, CANVAS);
  console.log(`centre offset (px): ${JSON.stringify(offset)}`);
  expect(Math.abs(offset.y), `vertical offset ${offset.y}`).toBeLessThanOrEqual(4);
  expect(Math.abs(offset.x), `horizontal offset ${offset.x}`).toBeLessThanOrEqual(4);
});
