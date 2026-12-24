import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject } from './helpers/memoryProject';
import { drag } from './helpers/zoneProject';
import { selectedBy } from './helpers/selection';
import { screenMatrix } from './helpers/svgScreen';
import { diveIntoSubsystem, waitForViewportToSettle } from './e2e-helpers';
import { canvasCommand } from './helpers/canvasCommand';

// Every node is mapped again when the node registry is replaced (the NodeDef watcher, an install,
// the official sync) and after any edit. ReactFlow is given new node objects then; the nodes it
// has already measured must stay on screen, keep the selection, and still follow a real change:
// new ports, a new size.

const CANVAS = '[data-testid="main-canvas"]';
const TYPE_FILE = 'archcanvas/nodedefs/local-box.yaml';

const boxType = (shape: string, ports: string[]) => `kind: NodeDef
apiVersion: v1
metadata:
  name: box
  namespace: local
  version: 1.0.0
  displayName: Box
  description: This project's own box type.
  icon: Box
  shape: ${shape}
spec:
  ports:
${ports.map((p) => `    - { name: ${p}, direction: outbound, protocol: [HTTP] }`).join('\n')}
`;

// The edge names a port the type doesn't declare yet, so it starts at the type's first port.
const MAIN = `apiVersion: v1
project: { name: redraw }
nodes:
  - { id: z, type: zone/cluster, displayName: Group, contains: [a] }
  - { id: a, type: local/box, displayName: A, position: { x: 0, y: 0 } }
  - { id: b, type: compute/service, displayName: Billing, position: { x: 400, y: 0 } }
  - { id: c, type: compute/service, displayName: Catalog, position: { x: 400, y: 200 } }
edges:
  - { from: { node: a, port: out-b }, to: { node: b } }
`;

const node = (page: Page, id: string) => page.locator(`${CANVAS} .react-flow__node[data-id="${id}"]`);

async function boxOf(page: Page, id: string) {
  const box = await node(page, id).boundingBox();
  if (!box) throw new Error(`${id} is not drawn`);
  return box;
}

/** Rewrites the type file and reloads the project's types, as the NodeDef watcher does when it sees the change. */
async function replaceType(page: Page, content: string) {
  await page.evaluate(
    async ([path, text]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      (w.__files__ as Map<string, string>).set(path, text);
      await w.__archcanvas_registryStore__.getState().reloadProjectLocal(w.__archcanvas_fileStore__.getState().fs);
    },
    [TYPE_FILE, content] as const,
  );
}

/** `escape`: the Escape key pressed where focus is, as a user clears a selection. */
type Change = 'registry' | 'rename' | 'escape';

/**
 * Runs `change` while recording the nodes drawn with `visibility: hidden`: on every frame, at
 * requestAnimationFrame and again late in the frame (from a resize observer created after
 * ReactFlow's), and on every change to a node's style in between. Recording goes on for 20 frames
 * after the change.
 *
 * The change starts a few milliseconds into a frame, from a timer. Made straight after a frame's
 * callbacks, ReactFlow measures the nodes again within that same frame, so no frame would see them.
 */
async function hiddenWhile(page: Page, change: Change): Promise<{ applied: boolean; frames: number; hidden: string[] }> {
  return page.evaluate(
    async ([canvas, kind]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const hidden: string[] = [];
      let frames = 0;
      let on = true;
      const sample = (when: string) => {
        const ids = [...document.querySelectorAll(`${canvas} .react-flow__node`)]
          .filter((el) => getComputedStyle(el).visibility === 'hidden')
          .map((el) => el.getAttribute('data-id') ?? '');
        if (ids.length > 0) hidden.push(`${when} frame ${frames}: ${ids.join(', ')}`);
      };
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
      document.body.appendChild(probe);
      const late = new ResizeObserver(() => sample('late in'));
      late.observe(probe);
      const styles = new MutationObserver(() => sample('a style change after'));
      styles.observe(document.querySelector(`${canvas} .react-flow__nodes`)!, {
        attributes: true,
        attributeFilter: ['style'],
        subtree: true,
      });
      const loop = () => {
        if (!on) return;
        frames++;
        probe.style.width = `${(frames % 2) + 1}px`;
        sample('at');
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
      await nextFrame();
      await new Promise((r) => setTimeout(r, 6));

      // Nodes render the store's selection, so what Escape did is read once they have been drawn again.
      const selected = () => document.querySelectorAll(`${canvas} .arch-node.selected`).length;
      let applied: boolean | undefined;
      let selectedBefore = 0;
      if (kind === 'registry') {
        const registry = w.__archcanvas_registryStore__.getState();
        const before = registry.registry;
        await registry.reloadProjectLocal(w.__archcanvas_fileStore__.getState().fs);
        applied = w.__archcanvas_registryStore__.getState().registry !== before;
      } else if (kind === 'rename') {
        const result = w.__archcanvas_graphStore__.getState().updateNode('__root__', 'b', { displayName: 'Billing API' });
        applied = result.ok === true;
      } else {
        selectedBefore = selected();
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
      for (let i = 0; i < 20; i++) await nextFrame();
      applied ??= selectedBefore > 0 && selected() === 0;
      on = false;
      late.disconnect();
      styles.disconnect();
      probe.remove();
      return { applied, frames, hidden };
    },
    [CANVAS, change] as const,
  );
}

test.describe('a node mapped again', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { [TYPE_FILE]: boxType('rectangle', ['out-a']), 'archcanvas/main.yaml': MAIN }, 'redraw');
    await expect(node(page, 'z').locator('.zone-frame-label')).toBeVisible();
    await expect(page.locator(`${CANVAS} .react-flow__edge`)).toHaveCount(1);
    await waitForViewportToSettle(page);
  });

  test('no node is hidden in any frame while the node registry is replaced', async ({ page }) => {
    const { applied, frames, hidden } = await hiddenWhile(page, 'registry');
    expect(applied).toBe(true);
    expect(frames).toBeGreaterThanOrEqual(20);
    expect(hidden).toEqual([]);
  });

  test('no node is hidden in any frame after another node is renamed', async ({ page }) => {
    const { applied, frames, hidden } = await hiddenWhile(page, 'rename');
    expect(applied).toBe(true);
    expect(frames).toBeGreaterThanOrEqual(20);
    await expect(node(page, 'b')).toContainText('Billing API');
    expect(hidden).toEqual([]);
  });

  test('an edge attaches to the port its type gains', { tag: '@view' }, async ({ page }) => {
    await replaceType(page, boxType('rectangle', ['out-a', 'out-b']));
    const handle = node(page, 'a').locator('.react-flow__handle[data-handleid="out-b"]');
    await expect(handle).toHaveCount(1);

    // Where the edge starts on screen, and where ReactFlow draws a right-hand port's attachment point.
    const start = async () =>
      page.evaluate(
        ([canvas, screenMatrixOf]) => {
          const path = document.querySelector<SVGPathElement>(`${canvas} .react-flow__edge path.react-flow__edge-path`);
          if (!path) return null;
          const p = path.getPointAtLength(0);
          const m = screenMatrixOf(path);
          return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
        },
        [CANVAS, await screenMatrix(page)] as const,
      );
    await expect
      .poll(async () => {
        const at = await start();
        const h = await handle.boundingBox();
        if (!at || !h) return null;
        return Math.max(Math.abs(at.x - (h.x + h.width)), Math.abs(at.y - (h.y + h.height / 2)));
      })
      .toBeLessThan(1.5);
  });

  test('two selected nodes stay selected when the node registry is replaced', async ({ page }) => {
    const b = await boxOf(page, 'b');
    const c = await boxOf(page, 'c');
    // A box drawn round both from the empty pane.
    await drag(page, { x: c.x + c.width + 12, y: c.y + c.height + 12 }, { x: b.x - 12, y: b.y - 12 });
    await expect.poll(() => selectedBy(page)).toEqual({ reactFlow: ['b', 'c'], store: ['b', 'c'] });

    const { applied } = await hiddenWhile(page, 'registry');
    expect(applied).toBe(true);

    expect(await selectedBy(page)).toEqual({ reactFlow: ['b', 'c'], store: ['b', 'c'] });
    const rect = await page.locator(`${CANVAS} .react-flow__nodesselection-rect`).boundingBox();
    expect(rect).not.toBeNull();
    expect(rect!.height).toBeGreaterThan(c.y + c.height - b.y - 2);
  });

  // Escape tells ReactFlow too, with its own select changes: only the nodes whose flag changes get
  // new objects, and they keep their measured size, so none is hidden then or at the next redraw.
  test('a box selection cleared by Escape hides no node, then or at the next redraw', async ({ page }) => {
    const b = await boxOf(page, 'b');
    const c = await boxOf(page, 'c');
    await drag(page, { x: c.x + c.width + 12, y: c.y + c.height + 12 }, { x: b.x - 12, y: b.y - 12 });
    await expect.poll(() => selectedBy(page)).toEqual({ reactFlow: ['b', 'c'], store: ['b', 'c'] });

    const escape = await hiddenWhile(page, 'escape');
    expect(escape.applied).toBe(true);
    expect(escape.hidden).toEqual([]);
    expect(await selectedBy(page)).toEqual({ reactFlow: [], store: [] });
    await expect(page.locator(`${CANVAS} .react-flow__nodesselection-rect`)).toHaveCount(0);

    const redraw = await hiddenWhile(page, 'rename');
    expect(redraw.applied).toBe(true);
    expect(redraw.hidden).toEqual([]);
    expect(await selectedBy(page)).toEqual({ reactFlow: [], store: [] });
    await expect(page.locator(`${CANVAS} .react-flow__nodesselection-rect`)).toHaveCount(0);
  });

  test("a zone's frame grows round a node its type makes wider", async ({ page }) => {
    const before = await boxOf(page, 'a');
    await replaceType(page, boxType('container', ['out-a']));
    await expect(node(page, 'a').locator('.arch-node')).toHaveClass(/\bnode-shape-container\b/);

    await expect.poll(async () => (await boxOf(page, 'a')).width).toBeGreaterThan(before.width + 30);
    await expect
      .poll(async () => {
        const a = await boxOf(page, 'a');
        const z = await boxOf(page, 'z');
        return z.x < a.x && z.x + z.width > a.x + a.width && z.y < a.y && z.y + z.height > a.y + a.height;
      })
      .toBe(true);
  });
});

test.describe('entering a subsystem', { tag: '@view' }, () => {
  // The subsystem's only node has the id of a node above it, which is drawn much wider.
  const ROOT = `apiVersion: v1
project: { name: nested }
nodes:
  - { id: api, type: compute/service, displayName: Public API gateway for every partner and app, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
`;
  const PAY = `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
`;

  const transform = (page: Page) =>
    page.evaluate((canvas) => {
      const m = new DOMMatrix(getComputedStyle(document.querySelector(`${canvas} .react-flow__viewport`)!).transform);
      return { x: m.e, y: m.f, zoom: m.a };
    }, CANVAS);

  test('frames its nodes at their own sizes, though one shares an id with a node above', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { 'archcanvas/main.yaml': ROOT, 'archcanvas/pay.yaml': PAY }, 'nested');
    await expect(node(page, 'api')).toContainText('Public API gateway');
    await waitForViewportToSettle(page);

    await diveIntoSubsystem(page, 'Payments');
    await expect(node(page, 'api')).toHaveText(/^API/);
    await waitForViewportToSettle(page);
    const entered = await transform(page);

    await canvasCommand(page, { type: 'fit-view' });
    await waitForViewportToSettle(page);
    const fitted = await transform(page);
    expect(Math.abs(entered.x - fitted.x)).toBeLessThan(1);
    expect(Math.abs(entered.y - fitted.y)).toBeLessThan(1);
    expect(Math.abs(entered.zoom - fitted.zoom)).toBeLessThan(0.01);
  });
});
