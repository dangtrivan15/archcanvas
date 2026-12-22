import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject } from './helpers/memoryProject';
import { boxOf, centre, drag, node } from './helpers/zoneProject';
import { selectedBy } from './helpers/selection';
import { screenMatrix } from './helpers/svgScreen';
import { diveIntoSubsystem, waitForViewportToSettle } from './e2e-helpers';

// The app keeps its own selection (what nodes render from) and ReactFlow keeps another (what a
// drag and the arrow keys move). Whoever changes the selection, both must hold the same nodes.

const CANVAS = '[data-testid="main-canvas"]';

// ReactFlow picks its multi-select key from the user agent: Meta on a Mac's, Control on any other.
// The test device's is Windows, and a Control-click on a macOS host opens the context menu, so a
// Cmd-click test pins a Mac user agent.
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAIN = `apiVersion: v1
project: { name: selection }
nodes:
  - { id: b, type: compute/service, displayName: Billing, position: { x: 0, y: 0 } }
  - { id: c, type: compute/service, displayName: Catalog, position: { x: 400, y: 0 } }
  - { id: d, type: compute/service, displayName: Delivery, position: { x: 0, y: 300 } }
edges:
  - { from: { node: b }, to: { node: c } }
`;

const NONE = { reactFlow: [], store: [] };
const both = (...ids: string[]) => ({ reactFlow: ids, store: ids });

async function open(page: Page, files: Record<string, string> = { 'archcanvas/main.yaml': MAIN }) {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, files, 'selection');
  await expect(page.locator(`${CANVAS} .react-flow__node`).first()).toBeVisible();
  await waitForViewportToSettle(page);
}

/** A box drawn round b and c from the empty pane. */
async function boxRoundBAndC(page: Page) {
  const b = await boxOf(page, 'b');
  const c = await boxOf(page, 'c');
  await drag(page, { x: c.x + c.width + 12, y: c.y + c.height + 12 }, { x: b.x - 12, y: b.y - 12 });
  await expect.poll(() => selectedBy(page)).toEqual(both('b', 'c'));
  await expect(page.locator(`${CANVAS} .react-flow__nodesselection-rect`)).toHaveCount(1);
}

/** Where the project file has each root node. */
const stored = (page: Page) =>
  page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nodes: any[] = (window as any).__archcanvas_fileStore__.getState().getCanvas('__root__').data.nodes;
    return Object.fromEntries(nodes.map((n) => [n.id, n.position]));
  });

/**
 * Clicks the edge from b to c a third of the way along, with `key` held. ReactFlow keeps no edge
 * selection of its own here (the edges are drawn from the store's), but a click on one acts on its
 * node selection.
 */
async function clickEdge(page: Page, key: 'Shift' | 'Meta') {
  const at = await page.evaluate(
    ([canvas, screenMatrixOf]) => {
      const path = document.querySelector<SVGPathElement>(`${canvas} .react-flow__edge path.react-flow__edge-path`)!;
      const p = path.getPointAtLength(path.getTotalLength() / 3);
      const m = screenMatrixOf(path);
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    },
    [CANVAS, await screenMatrix(page)] as const,
  );
  await page.keyboard.down(key);
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up(key);
}
const selectedEdges = (page: Page) => page.locator(`${CANVAS} .react-flow__edge-path.edge-selected`);

/** Two frames: whatever a key press set off has been drawn and written. */
const settled = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

test.describe('a selection the app changes reaches ReactFlow', () => {
  // ReactFlow resets its own selection as soon as a box starts, whatever key is held and whatever
  // the box then holds, and reports an empty selection the app does not take as a clear.
  test('an empty box after a selection clears both selections', async ({ page }) => {
    await open(page);
    const before = await stored(page);
    await boxRoundBAndC(page);

    // Empty pane right of d, below c.
    const c = await boxOf(page, 'c');
    const from = { x: c.x + 40, y: c.y + c.height + 120 };
    await drag(page, from, { x: from.x + 60, y: from.y + 60 });
    await expect.poll(() => selectedBy(page)).toEqual(NONE);

    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await settled(page);
    expect(await stored(page)).toEqual(before);
  });

  test("Escape clears ReactFlow's selection with the store's", { tag: '@view' }, async ({ page }) => {
    await open(page);
    await boxRoundBAndC(page);

    await page.keyboard.press('Escape');
    await expect.poll(() => selectedBy(page)).toEqual(NONE);
    await expect(page.locator(`${CANVAS} .react-flow__nodesselection-rect`)).toHaveCount(0);

    // A drag moves the node under the pointer, not the ones Escape deselected.
    const from = centre(await boxOf(page, 'b'));
    await drag(page, from, { x: from.x, y: from.y + 120 });
    await expect.poll(async () => (await stored(page)).b.y).toBeGreaterThan(0);
    expect((await stored(page)).c).toEqual({ x: 400, y: 0 });
  });

  test('Arrow keys after Escape move nothing', { tag: '@view' }, async ({ page }) => {
    await open(page);
    const before = await stored(page);
    await boxRoundBAndC(page);

    await page.keyboard.press('Escape');
    await expect.poll(() => selectedBy(page)).toEqual(NONE);
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await settled(page);
    expect(await stored(page)).toEqual(before);
  });

  test('Select All (⌘A) reaches ReactFlow', { tag: '@view' }, async ({ page }) => {
    await open(page);
    await node(page, 'b').click();
    await expect.poll(() => selectedBy(page)).toEqual(both('b'));
    // Off the node, so its own key handling plays no part.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    await page.keyboard.press('ControlOrMeta+a');
    await expect.poll(() => selectedBy(page)).toEqual(both('b', 'c', 'd'));
  });

  test('a right-click opens the menu and leaves the selection as it was', { tag: '@view' }, async ({ page }) => {
    await open(page);
    await boxRoundBAndC(page);

    await node(page, 'd').click({ button: 'right' });
    const properties = page.getByRole('button', { name: /^(Edit|View) Properties$/ });
    await expect(properties).toBeVisible();
    await expect.poll(() => selectedBy(page)).toEqual(both('b', 'c'));

    // The menu acts on the node it was opened on, and that selection reaches ReactFlow.
    await properties.click();
    await expect.poll(() => selectedBy(page)).toEqual(both('d'));
    await expect(page.locator(`${CANVAS} .react-flow__nodesselection-rect`)).toHaveCount(0);
  });

  test('a paste selects its copy in ReactFlow too', async ({ page }) => {
    await open(page);
    await node(page, 'b').click();
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(page.locator(`${CANVAS} .react-flow__node`)).toHaveCount(4);
    const ids = await page
      .locator(`${CANVAS} .react-flow__node`)
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));
    const copy = ids.filter((id) => !['b', 'c', 'd'].includes(id));
    expect(copy).toHaveLength(1);
    await expect.poll(() => selectedBy(page)).toEqual(both(copy[0]));
  });

  test("leaving a canvas leaves its selection: the parent's node of the same id is not selected", { tag: '@view' }, async ({ page }) => {
    // The subsystem's only node has the id of a node above it.
    const ROOT = `apiVersion: v1
project: { name: nested }
nodes:
  - { id: api, type: compute/service, displayName: Public API gateway, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
`;
    const PAY = `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
`;
    await open(page, { 'archcanvas/main.yaml': ROOT, 'archcanvas/pay.yaml': PAY });
    await diveIntoSubsystem(page, 'Payments');
    await expect(node(page, 'api')).toHaveText(/^API/);
    await waitForViewportToSettle(page);
    await node(page, 'api').click();
    await expect.poll(() => selectedBy(page)).toEqual(both('api'));

    await page.getByTestId('breadcrumb').getByRole('button', { name: 'Root' }).click();
    await expect(node(page, 'api')).toContainText('Public API gateway');
    await waitForViewportToSettle(page);
    expect(await selectedBy(page)).toEqual(NONE);
  });

  // Reveal opens the canvas and selects the node at once, before ReactFlow has been given it.
  test('a node revealed on another canvas is selected on both sides', { tag: '@view' }, async ({ page }) => {
    const ROOT = `apiVersion: v1
project: { name: nested }
nodes:
  - { id: api, type: compute/service, displayName: Gateway, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
`;
    // A lone database: the orphan check finds it.
    const PAY = `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: ledger, type: data/database, displayName: Ledger DB, args: { engine: PostgreSQL, replicas: 0 }, position: { x: 0, y: 0 } }
`;
    await open(page, { 'archcanvas/main.yaml': ROOT, 'archcanvas/pay.yaml': PAY });
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      w.__archcanvas_validationStore__.getState().runValidation('pay');
      w.__archcanvas_uiStore__.getState().openValidationPanel();
    });
    const finding = page.getByTestId('validation-finding').filter({ hasText: 'Ledger DB' }).first();
    await finding.click();

    await expect(node(page, 'ledger')).toBeVisible();
    await expect.poll(() => selectedBy(page)).toEqual(both('ledger'));
  });
});

// The user's decision: Shift-click adds to the selection, as Cmd-click (Ctrl-click off a Mac) does.
for (const [platform, userAgent] of [
  ['the test device (Windows)', undefined],
  ['a Mac', MAC_UA],
] as const) {
  test.describe(`Shift-click on ${platform}`, () => {
    if (userAgent) test.use({ userAgent });

    test('Shift-click adds a node to the selection, and takes it out again', async ({ page }) => {
      await open(page);
      await node(page, 'b').click();
      await node(page, 'c').click({ modifiers: ['Shift'] });
      await expect.poll(() => selectedBy(page)).toEqual(both('b', 'c'));

      await node(page, 'c').click({ modifiers: ['Shift'] });
      await expect.poll(() => selectedBy(page)).toEqual(both('b'));
    });

    test('a Shift-press that moves a pixel or two still adds the node', async ({ page }) => {
      await open(page);
      await node(page, 'b').click();
      const at = centre(await boxOf(page, 'c'));
      await page.keyboard.down('Shift');
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + 2, at.y + 2);
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect.poll(() => selectedBy(page)).toEqual(both('b', 'c'));
    });

    test('a Shift-click on an edge while a node is selected selects the edge alone', async ({ page }) => {
      await open(page);
      await node(page, 'b').click();
      await expect.poll(() => selectedBy(page)).toEqual(both('b'));

      await clickEdge(page, 'Shift');
      await expect(selectedEdges(page)).toHaveCount(1);
      await expect.poll(() => selectedBy(page)).toEqual(NONE);
    });
  });
}

test.describe('Cmd-click on a Mac', () => {
  test.use({ userAgent: MAC_UA });

  test('Cmd-click adds a node to the selection, and takes it out again', async ({ page }) => {
    await open(page);
    await node(page, 'b').click();
    await node(page, 'c').click({ modifiers: ['Meta'] });
    await expect.poll(() => selectedBy(page)).toEqual(both('b', 'c'));

    await node(page, 'c').click({ modifiers: ['Meta'] });
    await expect.poll(() => selectedBy(page)).toEqual(both('b'));
  });

  test('a Cmd-click on an edge while a node is selected selects the edge alone', async ({ page }) => {
    await open(page);
    await node(page, 'b').click();
    await expect.poll(() => selectedBy(page)).toEqual(both('b'));

    await clickEdge(page, 'Meta');
    await expect(selectedEdges(page)).toHaveCount(1);
    await expect.poll(() => selectedBy(page)).toEqual(NONE);
  });

  test('Cmd-click after Escape adds only the clicked node', async ({ page }) => {
    await open(page);
    await boxRoundBAndC(page);
    await page.keyboard.press('Escape');
    await expect.poll(() => selectedBy(page)).toEqual(NONE);

    await node(page, 'd').click({ modifiers: ['Meta'] });
    await expect.poll(() => selectedBy(page)).toEqual(both('d'));
  });
});
