import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp, waitForViewportToSettle } from './e2e-helpers';
import { legacyShapeFiles } from './helpers/legacyShapes';
import { openMemoryProject } from './helpers/memoryProject';
import { clearanceInside, outlinePolygon } from './helpers/outline';
import { channelDiff, colorColumn, type Rgb } from './helpers/pixels';

test.describe('UI polish regression tests', () => {

  // B1 — Context menu delete works on correct node
  test('context menu deletes the right-clicked node, not another', async ({ page }) => {
    await gotoApp(page);

    // Add two nodes
    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);

    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Database data\/database/ }).click();
    await page.waitForTimeout(200);

    await expect(page.locator('.react-flow__node')).toHaveCount(2);

    // Right-click the second node (Database)
    const dbNode = page.locator('.react-flow__node').nth(1);
    await dbNode.click({ button: 'right' });

    // Click "Delete" in context menu (scope to context menu to avoid
    // matching ReactFlow's accessibility descriptions that contain "delete")
    const contextMenu = page.locator('.fixed.z-50.bg-popover');
    await contextMenu.getByRole('button', { name: 'Delete' }).click();

    // Confirm deletion in the AlertDialog
    const confirmDialog = page.getByRole('alertdialog', { name: 'Confirm Delete' });
    await confirmDialog.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(200);

    // Only 1 node should remain
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
  });

  // B5 — Status bar grammar (singular/plural)
  test('status bar shows correct singular/plural for node count', async ({ page }) => {
    await gotoApp(page);
    const nodeCount = page.getByTestId('node-count');

    // 0 nodes
    await expect(nodeCount).toHaveAttribute('data-count', '0');
    await expect(nodeCount).toContainText('nodes');

    // Add 1 node
    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);

    await expect(nodeCount).toHaveAttribute('data-count', '1');
    await expect(nodeCount).toContainText(/\bnode\b/);

    // Add second node
    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Database data\/database/ }).click();
    await page.waitForTimeout(200);

    await expect(nodeCount).toHaveAttribute('data-count', '2');
    await expect(nodeCount).toContainText('nodes');
  });

  // U5 — New nodes named by displayName (not type key)
  test('new nodes show displayName, not type key', async ({ page }) => {
    await gotoApp(page);

    // Add a Service node
    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);

    // The node header name should show "Service", not the type key "compute/service"
    const node = page.locator('.react-flow__node').first();
    const headerName = node.locator('.arch-node-header-name');
    await expect(headerName).toHaveText('Service');
    // The header should NOT use the type path as the display name
    const headerText = await headerName.textContent();
    expect(headerText).not.toContain('compute/service');
  });

  // U1 — Right-click opens the node's menu and leaves the selection alone
  test('right-click opens the node menu without selecting the node', async ({ page }) => {
    await gotoApp(page);

    // Add a node
    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    const node = page.locator('.react-flow__node').first();
    await expect(node.locator('.arch-node')).not.toHaveClass(/selected/);

    await node.click({ button: 'right' });
    await expect(page.getByText('Edit Properties')).toBeVisible();
    await expect(node.locator('.arch-node')).not.toHaveClass(/selected/);

    // Close menu by pressing Escape
    await page.keyboard.press('Escape');
  });

  // U4 — Menu click does not deselect node (from Task 4 fix)
  test('clicking context menu item does not deselect the node', async ({ page }) => {
    await gotoApp(page);

    // Add a node
    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);

    // Right-click to open context menu
    const node = page.locator('.react-flow__node').first();
    await node.click({ button: 'right' });

    // Click "Edit Properties" — this should NOT deselect the node
    const contextMenu = page.locator('.fixed.z-50.bg-popover');
    await contextMenu.getByRole('button', { name: 'Edit Properties' }).click();
    await page.waitForTimeout(200);

    // The inner arch-node element should retain the "selected" class
    // (our store-based selection, not ReactFlow's internal selection)
    const archNode = node.locator('.arch-node');
    await expect(archNode).toHaveClass(/selected/);
  });

  // B3 — Toolbar tool modes
  test('toolbar buttons switch tool modes', async ({ page }) => {
    await gotoApp(page);

    // Find toolbar buttons by aria-label
    const selectBtn = page.getByRole('button', { name: 'Select' });
    const panBtn = page.getByRole('button', { name: 'Pan' });

    // Default mode should be "select" (data-active="true")
    await expect(selectBtn).toHaveAttribute('data-active', 'true');

    // Click Pan button
    await panBtn.click();
    await expect(panBtn).toHaveAttribute('data-active', 'true');
    // Inactive buttons don't have data-active (it's set to undefined, not "false")
    await expect(selectBtn).not.toHaveAttribute('data-active');

    // Switch back to Select
    await selectBtn.click();
    await expect(selectBtn).toHaveAttribute('data-active', 'true');
    await expect(panBtn).not.toHaveAttribute('data-active');
  });

  // A toggle's highlight neither flies out of the Select button nor hides Select's highlight
  test('turning on a toolbar toggle leaves the active tool highlighted', async ({ page }) => {
    await gotoApp(page);

    const selectBg = page.getByRole('button', { name: 'Select (V)' }).locator('div.bg-accent');
    const keyBtn = page.getByRole('button', { name: 'Key', exact: true });

    await keyBtn.click();
    // Read once, without retrying: a highlight that flies in is translated right after the click.
    const keyTransform = await keyBtn
      .locator('div.bg-accent')
      .evaluate((el) => getComputedStyle(el).transform);
    expect(keyTransform).toBe('none');

    // Let any layout animation settle, then read Select's highlight once.
    await page.waitForTimeout(800);
    const selectOpacity = await selectBg.evaluate((el) => getComputedStyle(el).opacity);
    expect(selectOpacity).toBe('1');
    await expect(page.getByRole('button', { name: 'Select (V)' })).toHaveAttribute('data-active', 'true');
  });

});

// Double-clicking empty canvas zooms ×2 around the cursor; under reduced motion it jumps (R6)
test.describe('double-click zoom on empty canvas', () => {
  type View = { x: number; y: number; zoom: number };

  const pane = (page: Page) => page.locator('[data-testid="main-canvas"] .react-flow__pane');
  const viewport = (page: Page) => page.locator('[data-testid="main-canvas"] .react-flow__viewport');

  const readViewport = (page: Page): Promise<View> =>
    viewport(page).evaluate((el) => {
      const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return { x: m.e, y: m.f, zoom: m.a };
    });

  /** Where the flow point drawn at pane pixel `at` under `from` sits on screen under `to`, minus `at`. */
  const drift = (from: View, to: View, at: { x: number; y: number }) => {
    const flow = { x: (at.x - from.x) / from.zoom, y: (at.y - from.y) / from.zoom };
    return Math.hypot(flow.x * to.zoom + to.x - at.x, flow.y * to.zoom + to.y - at.y);
  };

  /** Double-clicks the pane at `at` and returns every distinct viewport drawn, starting with the one before. */
  async function doubleClickPane(page: Page, at: { x: number; y: number }, modifiers?: Array<'Shift'>): Promise<View[]> {
    await viewport(page).evaluate((el) => {
      const frames: View[] = [];
      (window as unknown as { __frames: View[] }).__frames = frames;
      const t0 = performance.now();
      const tick = () => {
        const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
        const last = frames.at(-1);
        if (!last || last.x !== m.e || last.y !== m.f || last.zoom !== m.a) frames.push({ x: m.e, y: m.f, zoom: m.a });
        if (performance.now() - t0 < 800) requestAnimationFrame(tick);
      };
      tick();
    });
    await pane(page).dblclick({ position: at, modifiers });
    await page.waitForTimeout(900);
    return page.evaluate(() => (window as unknown as { __frames: View[] }).__frames);
  }

  /** Zooms out one step with the controls, so ×2 and ×0.5 both stay inside the zoom limits. */
  async function zoomOutOnce(page: Page) {
    await page.locator('.react-flow__controls-zoomout').click();
    await page.waitForTimeout(400);
  }

  test('zooms in ×2 around the cursor, out with Shift, in either tool mode', async ({ page }) => {
    await gotoApp(page);
    await zoomOutOnce(page);
    const at = { x: 420, y: 260 };

    const frames = await doubleClickPane(page, at);
    const start = frames[0];
    const end = frames[frames.length - 1];
    expect(end.zoom).toBeCloseTo(start.zoom * 2, 3);
    expect(frames.length).toBeGreaterThan(3); // a tween, not a jump
    // The point under the cursor stays under it on every frame, not only at the end.
    for (const f of frames) expect(drift(start, f, at)).toBeLessThan(1.5);

    const out = await doubleClickPane(page, at, ['Shift']);
    expect(out[out.length - 1].zoom).toBeCloseTo(start.zoom, 3);

    await page.keyboard.press('h');
    await expect(page.getByRole('button', { name: 'Pan (H)' })).toHaveAttribute('data-active', 'true');
    const panned = await doubleClickPane(page, at);
    expect(panned[panned.length - 1].zoom).toBeCloseTo(start.zoom * 2, 3);
  });

  test('with nodes on the canvas, a second double-click once zoomed in goes back to Fit View', async ({ page }) => {
    // A column: Fit View is limited by its height, so the pane's left edge stays empty.
    const column = `apiVersion: v1
project: { name: column }
nodes:
  - { id: a, type: compute/service, position: { x: 0, y: 0 } }
  - { id: b, type: compute/service, position: { x: 0, y: 300 } }
  - { id: c, type: compute/service, position: { x: 0, y: 600 } }
`;
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { 'archcanvas/main.yaml': column }, 'column');
    await expect(page.locator('[data-testid="main-canvas"] .react-flow__node').first()).toBeVisible();
    await waitForViewportToSettle(page);
    await page.locator('.react-flow__controls-fitview').click();
    await waitForViewportToSettle(page);
    const box = (await pane(page).boundingBox())!;
    const at = { x: 40, y: box.height / 2 };
    const fitted = await readViewport(page);

    const zoomed = await doubleClickPane(page, at);
    expect(zoomed[zoomed.length - 1].zoom).toBeCloseTo(fitted.zoom * 2, 3);

    const back = await doubleClickPane(page, at);
    const end = back[back.length - 1];
    expect(end.zoom).toBeCloseTo(fitted.zoom, 3);
    expect(end.x).toBeCloseTo(fitted.x, 0);
    expect(end.y).toBeCloseTo(fitted.y, 0);
  });

  test('double-clicking a node does not zoom the canvas', async ({ page }) => {
    await gotoApp(page);
    await page.keyboard.press('Meta+k');
    await page.getByRole('option', { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(600);
    // In Pan mode nodes are not draggable, which used to let ReactFlow's own double-click zoom through.
    await page.getByRole('button', { name: 'Pan (H)' }).click();
    await expect(page.getByRole('button', { name: 'Pan (H)' })).toHaveAttribute('data-active', 'true');
    const before = await readViewport(page);
    await page.locator('.react-flow__node').first().dblclick();
    await page.waitForTimeout(600);
    expect(await readViewport(page)).toEqual(before);
  });

  test('jumps in one frame under reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await gotoApp(page);
    await zoomOutOnce(page);
    const at = { x: 420, y: 260 };

    const frames = await doubleClickPane(page, at);
    expect(frames).toHaveLength(2); // the viewport before, then the zoomed one: nothing in between
    expect(frames[1].zoom).toBeCloseTo(frames[0].zoom * 2, 3);
    expect(drift(frames[0], frames[1], at)).toBeLessThan(1.5);
  });
});

/* ------------------------------------------------------------------ */
/*  Clip-path node shapes                                              */
/*  clip-path clips borders and box-shadows, so these shapes draw      */
/*  their outline inside the polygon. Hover, selection and diff must   */
/*  still show, and nothing rectangular may leak around the polygon.   */
/* ------------------------------------------------------------------ */

test.describe('clip-path node shapes', () => {
  // Strokes are 1.5 CSS px: read them at 4 device px per CSS px.
  test.use({ deviceScaleFactor: 4 });

  // No built-in type uses a clip-path outline any more: these are project-local types. The
  // diamond and the trapezoid are in the compute namespace, whose outline colour the hover and
  // selection test needs.
  const TYPES = {
    ...legacyShapeFiles('compute', ['diamond', 'trapezoid']),
    ...legacyShapeFiles('legacy', ['pentagon', 'hexagon']),
  };
  const PROJECT = `apiVersion: v1
project:
  name: shapes
nodes:
  - id: dia
    type: compute/diamond
    displayName: Resize
    position: { x: 0, y: 0 }
  - id: tra
    type: compute/trapezoid
    displayName: Nightly
    position: { x: 260, y: 0 }
  - id: pen
    type: legacy/pentagon
    displayName: Monitor
    position: { x: 520, y: 0 }
  - id: hex
    type: legacy/hexagon
    displayName: Pipeline
    position: { x: 780, y: 0 }
`;
  /** The same project before `pen` and `hex` were added and `tra` renamed. */
  const BASE = `apiVersion: v1
project:
  name: shapes
nodes:
  - id: dia
    type: compute/diamond
    displayName: Resize
    position: { x: 0, y: 0 }
  - id: tra
    type: compute/trapezoid
    displayName: Hourly
    position: { x: 260, y: 0 }
  - id: gone
    type: compute/diamond
    displayName: Gone
    position: { x: 0, y: 200 }
`;

  const arch = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"] .arch-node`);

  async function open(page: Page, palette: string, mode: string) {
    await page.addInitScript(([p, m]) => {
      localStorage.setItem('archcanvas:theme', JSON.stringify({ palette: p, mode: m, uiScale: 100 }));
    }, [palette, mode]);
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { ...TYPES, 'archcanvas/main.yaml': PROJECT }, 'shapes');
    for (const [id, shape] of [['dia', 'diamond'], ['tra', 'trapezoid'], ['pen', 'pentagon'], ['hex', 'hexagon']]) {
      await expect(arch(page, id)).toHaveClass(new RegExp(`\\bnode-shape-${shape}\\b`));
    }
    await page.mouse.move(1, 1);
    await waitForViewportToSettle(page);
  }

  async function showDiff(page: Page) {
    await page.evaluate((base) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const diff = (window as any).__archcanvas_diffStore__.getState();
      diff.setAvailable(true);
      diff.computeFromYaml(new Map([['__root__', base]]));
      diff.enable();
    }, BASE);
    await expect(arch(page, 'pen')).toHaveClass(/diff-added/);
    await expect(arch(page, 'gone')).toHaveClass(/diff-removed/);
    await waitForViewportToSettle(page);
  }

  /** The colours straight down through the top edge of a node, centred, over its first 10 CSS px. */
  async function topEdge(page: Page, id: string): Promise<{ colors: Rgb[]; perCssPx: number }> {
    const { x, y, zoom } = await arch(page, id).evaluate((el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top, zoom: r.width / el.offsetWidth };
    });
    const colors = await colorColumn(page, x, y, 10 * zoom);
    return { colors, perCssPx: colors.length / 10 };
  }

  /** How many CSS px of the top edge look different (any channel off by more than 24). */
  const differingCssPx = (a: { colors: Rgb[]; perCssPx: number }, b: { colors: Rgb[] }) =>
    a.colors.filter((c, i) => channelDiff(c, b.colors[i]) > 24).length / a.perCssPx;

  // In these palettes the compute namespace outline is the selection colour.
  for (const [palette, mode] of [['rose-pine', 'light'], ['catppuccin', 'dark']] as const) {
    test(`hover and selection show on compute-namespace clip-path nodes (${palette} ${mode})`, async ({ page }) => {
      await open(page, palette, mode);
      for (const id of ['dia', 'tra']) {
        const rest = await topEdge(page, id);
        await arch(page, id).hover();
        const hover = await topEdge(page, id);
        await arch(page, id).click();
        await page.mouse.move(1, 1);
        await expect(arch(page, id)).toHaveClass(/selected/);
        const selected = await topEdge(page, id);
        await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
        await expect(arch(page, id)).not.toHaveClass(/selected/);

        expect.soft(differingCssPx(hover, rest), `${id}: hover changes the outline`).toBeGreaterThanOrEqual(0.75);
        expect.soft(differingCssPx(selected, rest), `${id}: selection changes the edge`).toBeGreaterThanOrEqual(3);
        expect.soft(differingCssPx(selected, hover), `${id}: selection differs from hover`).toBeGreaterThanOrEqual(2);
      }
    });
  }

  test('no rectangular ring or shadow around a clip-path node, in any state', async ({ page }) => {
    await open(page, 'rose-pine', 'light');
    const boxShadows = () =>
      page.evaluate(() => [...document.querySelectorAll('.arch-node')].map((el) => [el.className, getComputedStyle(el).boxShadow]));
    const expectNone = async (state: string) => {
      for (const [cls, shadow] of await boxShadows()) {
        expect(shadow, `${state}: ${cls}`).toBe('none');
      }
    };

    await expectNone('rest');
    await arch(page, 'dia').hover();
    await expectNone('hover');
    await arch(page, 'dia').click();
    await arch(page, 'hex').click({ modifiers: ['Shift'] });
    await expect(arch(page, 'hex')).toHaveClass(/selected/);
    await expectNone('selected');
    await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
    await showDiff(page);
    await expect(arch(page, 'tra')).toHaveClass(/diff-modified/);
    await expectNone('diff');
  });

  test('a taller pentagon keeps its header and diff badge inside its outline', async ({ page }) => {
    await open(page, 'rose-pine', 'light');
    await showDiff(page);
    const pentagon = arch(page, 'pen');
    // The node isn't clipped, only its layers are, so the outline is read from the layer's polygon.
    const polygon = await outlinePolygon(pentagon);
    for (const part of ['.arch-node-header-icon', '.arch-node-header-name', '.arch-node-diff-badge']) {
      // Each part's box, less 1px of anti-aliasing a side.
      const box = await pentagon.locator(part).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left + 1, top: r.top + 1, right: r.right - 1, bottom: r.bottom - 1 };
      });
      const clearance = clearanceInside(polygon, box, 0);
      expect(clearance, `${part} clears the pentagon's outline by ${clearance.toFixed(2)} px`).toBeGreaterThanOrEqual(0);
    }
  });
});

test.describe('form controls follow the theme', () => {
  /** A theme colour as the browser computes it, for comparing with computed styles. */
  const themeColor = (page: Page, name: string) =>
    page.evaluate((n) => {
      const probe = document.createElement('div');
      probe.style.color = `var(--color-${n})`;
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, name);

  const outlineOf = (page: Page, selector: string) =>
    page.locator(selector).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: cs.outlineWidth, color: cs.outlineColor };
    });

  test('a text field has an input-token border and muted placeholder, and shows the ring when clicked', async ({ page }) => {
    await gotoApp(page);
    await page.evaluate(() =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__archcanvas_uiStore__.setState({ rightPanelMode: 'entities', rightPanelCollapsed: false }),
    );
    const filter = page.getByPlaceholder('Filter entities...');
    const rest = await filter.evaluate((el) => ({
      border: getComputedStyle(el).borderTopColor,
      placeholder: getComputedStyle(el, '::placeholder').color,
    }));
    expect(rest.border).toBe(await themeColor(page, 'input'));
    expect(rest.placeholder).toBe(await themeColor(page, 'muted-foreground'));

    await filter.click();
    await expect(filter).toBeFocused();
    expect(await outlineOf(page, 'input:focus')).toEqual({ style: 'solid', width: '2px', color: await themeColor(page, 'ring') });
  });

  test('the node-type flyout filter shows the ring when clicked', async ({ page }) => {
    await gotoApp(page);
    await page.getByRole('button', { name: 'Add Node (N)' }).hover();
    const filter = page.getByTestId('node-type-overlay').getByPlaceholder('Filter types...');
    expect(await filter.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe(await themeColor(page, 'input'));

    await filter.click();
    await expect(filter).toBeFocused();
    expect(await outlineOf(page, 'input:focus')).toEqual({ style: 'solid', width: '2px', color: await themeColor(page, 'ring') });
  });

  test('the UI scale slider shows the ring on keyboard focus', async ({ page }) => {
    await gotoApp(page);
    await page.getByRole('menuitem', { name: 'View' }).click();
    await page.getByRole('menuitem', { name: 'Appearance' }).click();
    const slider = page.getByRole('dialog').locator('input[type="range"]');
    await expect(page.getByRole('dialog')).toBeVisible();
    for (let i = 0; i < 20 && !(await slider.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(slider).toBeFocused();
    expect(await outlineOf(page, 'input[type="range"]')).toEqual({ style: 'solid', width: '2px', color: await themeColor(page, 'ring') });
  });
});
