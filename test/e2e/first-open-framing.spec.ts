import { expect, type Page, type TestInfo } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { canvasCommand } from './helpers/canvasCommand';

// Opening a project with explicit positions must frame the whole diagram: every node inside the
// pane, the diagram centred in it, and filling most of it. The project is opened the way a user
// opens one: the gate's Open… button, the app's own directory picker call, a real directory
// handle (the browser's private file system stands in for the folder the user would pick).
//
// ReactFlow first measures the canvas while the panel group still splits it into equal thirds;
// its own resize observer reports the real width in the same frame as the node sizes, but after
// them. A fit run straight from the node sizes framed the diagram into the left third.

const MAIN = `apiVersion: archcanvas/v1
project:
  name: Shopfront
nodes:
  - { id: cdn, type: network/cdn, displayName: Edge CDN, position: { x: -300, y: 0 } }
  - { id: web, type: client/web-app, displayName: Storefront Web, position: { x: 0, y: 0 } }
  - { id: mobile, type: client/mobile-app, displayName: Mobile App, position: { x: 300, y: 0 } }
  - { id: gateway, type: network/api-gateway, displayName: API Gateway, position: { x: 150, y: 170 } }
  - { id: auth, type: security/auth-provider, displayName: Identity, position: { x: 480, y: 170 } }
  - { id: catalog, type: compute/service, displayName: Catalog Service, position: { x: -250, y: 340 } }
  - { id: monitoring, type: observability/monitoring, displayName: Metrics, position: { x: 620, y: 340 } }
  - { id: search, type: data/search-index, displayName: Product Search, position: { x: -300, y: 620 } }
  - { id: cache, type: data/cache, displayName: Session Cache, position: { x: -20, y: 620 } }
  - { id: orders, type: data/database, displayName: Orders DB, position: { x: 230, y: 620 } }
  - { id: events, type: messaging/message-queue, displayName: Order Events, position: { x: 500, y: 620 } }
  - { id: worker, type: compute/worker, displayName: Fulfillment Worker, position: { x: 500, y: 790 } }
edges:
  - { from: { node: web }, to: { node: gateway }, protocol: HTTPS }
  - { from: { node: gateway }, to: { node: catalog }, protocol: HTTPS }
`;

const CANVAS = '[data-testid="main-canvas"]';
const node = (page: Page, id: string) => page.locator(`${CANVAS} .react-flow__node[data-id="${id}"]`);

type Frame =
  | { t: number; kind: 'pane'; w: number; h: number; x: number }
  | { t: number; kind: 'transform'; v: string };

/** The picker hands back a real directory handle holding `main`, so open() runs unchanged. */
async function servePickedFolder(page: Page, main: string) {
  await page.addInitScript((yaml) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).showDirectoryPicker = async () => {
      const opfs = await navigator.storage.getDirectory();
      const root = await opfs.getDirectoryHandle('shopfront', { create: true });
      const dir = await root.getDirectoryHandle('archcanvas', { create: true });
      const file = await dir.getFileHandle('main.yaml', { create: true });
      const w = await file.createWritable();
      await w.write(yaml);
      await w.close();
      return root;
    };
  }, main);
}

/** Records every size or left-edge change of the canvas pane and every viewport transform. */
async function recordTimeline(page: Page) {
  await page.addInitScript((canvas) => {
    const frames: unknown[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__frames = frames;
    let pane: Element | null = null;
    let viewport: HTMLElement | null = null;
    const watch = () => {
      const p = document.querySelector(`${canvas} .react-flow`);
      if (p && p !== pane) {
        pane = p;
        new ResizeObserver(() => {
          const r = p.getBoundingClientRect();
          frames.push({ t: performance.now(), kind: 'pane', w: r.width, h: r.height, x: r.left });
        }).observe(p);
      }
      const v = p?.querySelector<HTMLElement>('.react-flow__viewport') ?? null;
      if (v && v !== viewport) {
        viewport = v;
        frames.push({ t: performance.now(), kind: 'transform', v: v.style.transform });
        new MutationObserver(() => {
          frames.push({ t: performance.now(), kind: 'transform', v: v.style.transform });
        }).observe(v, { attributes: true, attributeFilter: ['style'] });
      }
      if (!pane || !viewport) requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  }, CANVAS);
}

/** The viewport transform; it changes on every frame of a fit tween. */
const viewportTransform = (page: Page) =>
  page.evaluate(
    (canvas) => document.querySelector<HTMLElement>(`${canvas} .react-flow__viewport`)?.style.transform ?? '',
    CANVAS,
  );

/** Waits until the transform holds still across reads spanning 600 ms, longer than the 500 ms
 *  safety timer that may still be about to start the fit. */
async function waitForSettledViewport(page: Page) {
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
}

/** The pane at the moment the fit started moving the viewport, and the pane changes after it. */
function summarise(frames: Frame[]) {
  const transforms = frames.filter((f): f is Extract<Frame, { kind: 'transform' }> => f.kind === 'transform');
  const panes = frames.filter((f): f is Extract<Frame, { kind: 'pane' }> => f.kind === 'pane');
  const firstMove = transforms.find((f) => f.v !== transforms[0]?.v);
  const paneAt = (t: number) => panes.filter((p) => p.t <= t).at(-1) ?? null;
  return {
    initialPane: panes[0] ?? null,
    firstFitAt: firstMove?.t ?? null,
    paneAtFirstFit: firstMove ? paneAt(firstMove.t) : null,
    paneChangesAfterFirstFit: firstMove ? panes.filter((p) => p.t > firstMove.t) : [],
    finalPane: panes.at(-1) ?? null,
    finalTransform: transforms.at(-1)?.v ?? null,
  };
}

async function expectFramed(page: Page, testInfo: TestInfo) {
  await expect(node(page, 'worker')).toBeVisible();
  await waitForSettledViewport(page);

  const geometry = await page.evaluate((canvas) => {
    const pane = document.querySelector(`${canvas} .react-flow`)!.getBoundingClientRect();
    // The main canvas's own node layer, not a subsystem preview's inside a node.
    const layer = document.querySelector(`${canvas} .react-flow__nodes`)!;
    const boxes = [...layer.children]
      .filter((n) => n.classList.contains('react-flow__node'))
      .map((n) => {
        const r = n.getBoundingClientRect();
        return { id: n.getAttribute('data-id'), left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      });
    return { pane: { left: pane.left, top: pane.top, right: pane.right, bottom: pane.bottom }, boxes };
  }, CANVAS);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const frames = (await page.evaluate(() => (window as any).__frames)) as Frame[];

  const { pane, boxes } = geometry;
  const union = {
    left: Math.min(...boxes.map((b) => b.left)),
    top: Math.min(...boxes.map((b) => b.top)),
    right: Math.max(...boxes.map((b) => b.right)),
    bottom: Math.max(...boxes.map((b) => b.bottom)),
  };
  const paneW = pane.right - pane.left;
  const paneH = pane.bottom - pane.top;
  const offset = {
    x: (union.left + union.right) / 2 - (pane.left + pane.right) / 2,
    y: (union.top + union.bottom) / 2 - (pane.top + pane.bottom) / 2,
  };
  const fill = Math.max((union.right - union.left) / paneW, (union.bottom - union.top) / paneH);
  // fitView centres the diagram in the size it read, so twice the centre is that size.
  const fittedTo = {
    w: 2 * ((union.left + union.right) / 2 - pane.left),
    h: 2 * ((union.top + union.bottom) / 2 - pane.top),
  };
  const summary = { pane: { w: paneW, h: paneH, x: pane.left }, offset, fill, fittedTo, ...summarise(frames) };
  await testInfo.attach('timeline', {
    body: JSON.stringify({ summary, frames }, null, 2),
    contentType: 'application/json',
  });
  console.log(`[${testInfo.title}] ${JSON.stringify({ pane: summary.pane, offset, fill, fittedTo })}`);

  expect(boxes).toHaveLength(12);
  for (const b of boxes) {
    expect(b.left, `${b.id} left`).toBeGreaterThanOrEqual(pane.left - 1);
    expect(b.top, `${b.id} top`).toBeGreaterThanOrEqual(pane.top - 1);
    expect(b.right, `${b.id} right`).toBeLessThanOrEqual(pane.right + 1);
    expect(b.bottom, `${b.id} bottom`).toBeLessThanOrEqual(pane.bottom + 1);
  }
  expect(Math.abs(offset.x), `horizontal offset ${offset.x}`).toBeLessThanOrEqual(4);
  expect(Math.abs(offset.y), `vertical offset ${offset.y}`).toBeLessThanOrEqual(4);
  expect(fill, 'share of the pane the diagram fills').toBeGreaterThanOrEqual(0.75);
}

/** The settled viewport after Fit View, which measures the nodes as they are now. */
async function fitViewTransform(page: Page): Promise<string> {
  await canvasCommand(page, { type: 'fit-view' });
  await waitForSettledViewport(page);
  return viewportTransform(page);
}

function parseTransform(transform: string) {
  const m = /translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)\s*scale\(([-\d.e]+)\)/.exec(transform);
  if (!m) throw new Error(`not a viewport transform: ${transform}`);
  return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
}

async function openFromGate(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /open…/i }).click();
}

test.describe('first-open framing', () => {
  test('opening a positioned project from the gate frames the whole diagram', async ({ page }, testInfo) => {
    await servePickedFolder(page, MAIN);
    await recordTimeline(page);
    await openFromGate(page);
    await expectFramed(page, testInfo);
  });

  test('the framing holds with the right panel collapsed by a saved preference', async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'archcanvas:panel-layout',
        JSON.stringify({ leftCollapsed: false, rightCollapsed: true, showStatusBar: true }),
      );
    });
    await servePickedFolder(page, MAIN);
    await recordTimeline(page);
    await openFromGate(page);
    await expectFramed(page, testInfo);
    // The saved preference took effect: only the collapsed panel's 28 px strip is right of the pane.
    const rightGap = await page.evaluate(
      (canvas) => window.innerWidth - document.querySelector(`${canvas} .react-flow`)!.getBoundingClientRect().right,
      CANVAS,
    );
    expect(rightGap).toBeLessThan(40);
  });

  // Type keys are set in the code font, and several here are wider than their node's name, so the
  // font widens those nodes when it arrives. Held back, it lands after the canvas is first drawn.
  test('the opening fit waits for the code font that sizes the nodes', async ({ page }, testInfo) => {
    let held = 0;
    await page.route('**/fonts/monaspace-argon/**', async (route) => {
      held++;
      await new Promise((r) => setTimeout(r, 500));
      await route.continue();
    });
    await servePickedFolder(page, MAIN);
    await recordTimeline(page);
    await openFromGate(page);
    await expectFramed(page, testInfo);
    // The font really was held back: moved font files would leave this test proving nothing.
    expect(held, 'requests for the code font that were held back').toBeGreaterThan(0);

    const opened = parseTransform(await viewportTransform(page));
    const refitted = parseTransform(await fitViewTransform(page));
    expect(Math.abs(opened.x - refitted.x), `x ${opened.x} vs Fit View ${refitted.x}`).toBeLessThanOrEqual(1);
    expect(Math.abs(opened.y - refitted.y), `y ${opened.y} vs Fit View ${refitted.y}`).toBeLessThanOrEqual(1);
    expect(Math.abs(opened.zoom - refitted.zoom)).toBeLessThanOrEqual(0.002);
  });
});
