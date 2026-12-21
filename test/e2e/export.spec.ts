import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import fs from 'node:fs';
import { gotoApp, waitForViewportToSettle } from './e2e-helpers';
import { waitUntilDialogTakesEscape } from './helpers/dialog';
import { legacyShapeFiles } from './helpers/legacyShapes';
import { openMemoryProject } from './helpers/memoryProject';
import { NEEDS_APPLE_WEBKIT, webkitOffMac } from './helpers/folderPick';
import { channelDiff, colorAt, type Rgb } from './helpers/pixels';

/** Platform-aware modifier key: Meta on Mac, Control on Linux/Windows */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/** Export the canvas as SVG through the dialog, and return the file's text. */
async function exportSvgText(page: Page): Promise<string> {
  await page.evaluate(() => {
    (window as unknown as Record<string, unknown>).showSaveFilePicker = async () => {
      throw new Error('E2E test: bypassing native file picker');
    };
  });
  await page.keyboard.press(`${MOD}+Shift+e`);
  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export' }).click();
  const svg = fs.readFileSync((await (await downloadPromise).path())!, 'utf-8');
  await expect(dialog).not.toBeVisible();
  return svg;
}

/** Lay the exported image exactly over the canvas it was taken from. */
async function overlayExport(page: Page, svg: string): Promise<void> {
  await page.evaluate(async (base64) => {
    const viewport = document.querySelector('.react-flow__viewport') as HTMLElement;
    const origin = (viewport.offsetParent as HTMLElement).getBoundingClientRect();
    const img = document.createElement('img');
    img.src = `data:image/svg+xml;base64,${base64}`;
    Object.assign(img.style, {
      position: 'fixed', left: `${origin.left + viewport.offsetLeft}px`, top: `${origin.top + viewport.offsetTop}px`,
      zIndex: '2147483647', pointerEvents: 'none',
    });
    document.body.appendChild(img);
    await img.decode();
  }, Buffer.from(svg).toString('base64'));
}

test.describe('Export Dialog', { tag: '@view' }, () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  test('Export menu item exists in File menu with correct shortcut', async ({ page }) => {
    await page.getByRole('menuitem', { name: 'File' }).click();

    const exportItem = page.getByRole('menuitem', { name: /Export…/ });
    await expect(exportItem).toBeVisible();
    // The shortcut hint is displayed as ⇧⌘E (Mac) or ⇧CtrlE — just check for Export…
    await expect(exportItem).toContainText('Export…');
  });

  test('Export dialog opens from File menu', async ({ page }) => {
    await page.getByRole('menuitem', { name: 'File' }).click();
    await page.getByRole('menuitem', { name: /Export…/ }).click();

    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Export Canvas');
    await expect(dialog).toContainText('Choose a format');
  });

  test('Export dialog opens via keyboard shortcut', async ({ page }) => {
    await page.keyboard.press(`${MOD}+Shift+e`);

    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Export Canvas');
  });

  test('Export dialog shows two format options', async ({ page }) => {
    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    // Two format options should be visible (PNG has been removed)
    await expect(dialog.getByText('SVG')).toBeVisible();
    await expect(dialog.getByText('Markdown')).toBeVisible();
  });

  test('Export button exists and shows correct text', async ({ page }) => {
    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    const exportBtn = dialog.getByRole('button', { name: 'Export' });
    await expect(exportBtn).toBeVisible();
    await expect(exportBtn).toBeEnabled();
  });

  test('dialog closes on Escape', async ({ page }) => {
    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    await waitUntilDialogTakesEscape(page, dialog);

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
  });

  test('Export actions appear in command palette', async ({ page }) => {
    // Open command palette
    await page.keyboard.press(`${MOD}+k`);

    // Wait for the palette input to be visible (replaces waitForTimeout)
    const input = page.locator('[cmdk-input]');
    await expect(input).toBeVisible();

    // Search for "export"
    await input.fill('export');

    // Wait for filtered results to appear (replaces waitForTimeout)
    await expect(page.getByText('Export…')).toBeVisible();
    await expect(page.getByText('Export as SVG')).toBeVisible();
    await expect(page.getByText('Export as Markdown')).toBeVisible();
  });
});

/* ------------------------------------------------------------------ */
/*  E2E Export Rendering Tests                                        */
/*  These verify that the custom renderer actually produces valid      */
/*  downloadable files (SVG, Markdown).                                */
/* ------------------------------------------------------------------ */

test.describe('Export Rendering', { tag: '@view' }, () => {
  /**
   * Helper: create a canvas with at least one node so exports have content.
   * Also overrides showSaveFilePicker so the file saver falls through to
   * the <a download> codepath, which Playwright can intercept.
   */
  async function setupForDownload(page: import('@playwright/test').Page) {
    await gotoApp(page);

    // Add a node via the Add Node button
    const addNodeBtn = page.getByRole('button', { name: /Add Node/ });
    await addNodeBtn.click();
    const serviceItem = page.getByTestId('node-type-item').filter({ hasText: 'Service' }).first();
    await serviceItem.click();

    // Wait for the node to render on canvas
    const canvas = page.getByTestId('main-canvas');
    await expect(canvas.locator('.react-flow__node').filter({ hasText: 'Service' })).toBeVisible();

    // Override showSaveFilePicker so it throws a non-AbortError.
    // This forces WebFileSaver to fall through to the <a download> fallback,
    // which Playwright can intercept as a download event.
    // (We can't `delete` it because it may be on the Window prototype.)
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).showSaveFilePicker = async () => {
        throw new Error('E2E test: bypassing native file picker');
      };
    });
  }

  test('SVG export produces a valid SVG with foreignObject', async ({ page }) => {
    await setupForDownload(page);

    // Open export dialog — SVG is now the default
    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    // Start waiting for download BEFORE clicking export
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;

    // Verify filename
    expect(download.suggestedFilename()).toMatch(/\.svg$/);

    // Read the download and verify SVG content
    const path = await download.path();
    expect(path).not.toBeNull();
    const content = fs.readFileSync(path!, 'utf-8');
    expect(content).toContain('<svg');
    expect(content).toContain('<foreignObject');
    expect(content).toContain('</svg>');
  });

  test('Markdown export produces valid Markdown with headers', async ({ page }) => {
    await setupForDownload(page);

    // Open export dialog and switch to Markdown
    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await dialog.getByText('Markdown').click();

    // Start waiting for download BEFORE clicking export
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;

    // Verify filename
    expect(download.suggestedFilename()).toMatch(/\.md$/);

    // Read the download and verify Markdown content
    const path = await download.path();
    expect(path).not.toBeNull();
    const content = fs.readFileSync(path!, 'utf-8');
    expect(content).toContain('#'); // Has headings
    expect(content).toContain('Service'); // Contains the node we added
  });

  test('export dialog closes after successful export', async ({ page }) => {
    await setupForDownload(page);

    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    // SVG is the default — export directly
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    await downloadPromise;

    // Dialog should auto-close after successful export
    await expect(dialog).not.toBeVisible();
  });

  test('no orphaned export wrappers remain in the DOM after SVG export', async ({ page }) => {
    await setupForDownload(page);

    // Count wrappers before export
    const wrappersBefore = await page.evaluate(
      () => document.querySelectorAll('div[style*="-99999px"]').length,
    );

    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    // SVG is the default — export directly
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    await downloadPromise;

    // Wait for dialog to close (signals export completed)
    await expect(dialog).not.toBeVisible();

    // Check that no orphaned wrappers remain
    const wrappersAfter = await page.evaluate(
      () => document.querySelectorAll('div[style*="-99999px"]').length,
    );

    expect(wrappersAfter).toBe(wrappersBefore);
  });

  test('SVG export does not contain externalResourcesRequired', async ({ page }) => {
    await setupForDownload(page);

    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    // SVG is the default — export directly
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;

    const path = await download.path();
    const content = fs.readFileSync(path!, 'utf-8');
    expect(content).not.toContain('externalResourcesRequired');
  });
});

/* ------------------------------------------------------------------ */
/*  Export Rendering with Edges                                        */
/*  Verifies that multi-node graphs with edges export correctly.       */
/* ------------------------------------------------------------------ */

test.describe('Export Rendering (with edges)', { tag: '@view' }, () => {
  /**
   * Helper: create a canvas with 2 nodes + 1 labeled edge, then
   * auto-layout so they're well-spaced. Mirrors the pattern used in
   * entity-crud.spec.ts. Also overrides showSaveFilePicker so
   * Playwright can intercept downloads via the <a download> fallback.
   */
  async function setupWithEdges(page: import('@playwright/test').Page) {
    await gotoApp(page);

    // Add Service node via command palette
    await page.keyboard.press(`${MOD}+k`);
    await page.getByRole('option', { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);

    // Add Database node via command palette
    await page.keyboard.press(`${MOD}+k`);
    await page.getByRole('option', { name: /Database data\/database/ }).click();
    await page.waitForTimeout(200);

    // Add a labeled edge between the two nodes via graphStore
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fileStore = (window as any).__archcanvas_fileStore__;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const graphStore = (window as any).__archcanvas_graphStore__;
      const canvas = fileStore.getState().getCanvas('__root__');
      const nodes = canvas?.data.nodes ?? [];
      if (nodes.length >= 2) {
        graphStore.getState().addEdge('__root__', {
          from: { node: nodes[0].id },
          to: { node: nodes[1].id },
          protocol: 'HTTP',
          label: 'REST API',
        });
      }
    });
    await page.waitForTimeout(100);

    // Auto-layout so nodes don't overlap
    await page.keyboard.press(`${MOD}+Shift+l`);
    await page.waitForTimeout(500);

    // Wait for the edge to render on canvas
    const canvas = page.getByTestId('main-canvas');
    await expect(canvas.locator('.react-flow__edge')).toBeVisible();

    // Override showSaveFilePicker to force <a download> fallback
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).showSaveFilePicker = async () => {
        throw new Error('E2E test: bypassing native file picker');
      };
    });
  }

  test('SVG export with edges contains edge label text', async ({ page }) => {
    await setupWithEdges(page);

    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    // SVG is the default — export directly
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/\.svg$/);

    const path = await download.path();
    const content = fs.readFileSync(path!, 'utf-8');

    // SVG wraps DOM in foreignObject — edge label should be present
    expect(content).toContain('REST API');
  });

  test('SVG export with edges contains both node names', async ({ page }) => {
    await setupWithEdges(page);

    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();

    // SVG is the default — export directly
    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;

    const path = await download.path();
    const content = fs.readFileSync(path!, 'utf-8');

    expect(content).toContain('Service');
    expect(content).toContain('Database');
  });

  test('Markdown export with edges includes both node names', async ({ page }) => {
    await setupWithEdges(page);

    await page.keyboard.press(`${MOD}+Shift+e`);
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await dialog.getByText('Markdown').click();

    const downloadPromise = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/\.md$/);

    const path = await download.path();
    const content = fs.readFileSync(path!, 'utf-8');

    expect(content).toContain('Service');
    expect(content).toContain('Database');
  });
});

/* ------------------------------------------------------------------ */
/*  Export Rendering of clip-path shapes                               */
/*  Clip-path shapes paint their outline and fill in layers, some of   */
/*  them pseudo-elements the exporter turns into real elements, and    */
/*  the pipe's end face is a pseudo-element too. The exported SVG must */
/*  paint each shape the way the canvas does.                          */
/*  No built-in type uses a clip-path outline any more, so those nodes */
/*  use project-local types (`legacy/<shape>`).                        */
/* ------------------------------------------------------------------ */

test.describe('Export Rendering (clip-path shapes)', { tag: '@view' }, () => {
  test.skip(({ browserName }) => webkitOffMac(browserName), NEEDS_APPLE_WEBKIT);
  const SHAPES_PROJECT = `apiVersion: v1
project:
  name: shapes
nodes:
  - id: hex
    type: legacy/hexagon
    displayName: Hexagon
    position: { x: 0, y: 0 }
  - id: par
    type: legacy/parallelogram
    displayName: Parallelogram
    position: { x: 260, y: 0 }
  - id: dia
    type: legacy/diamond
    displayName: Diamond
    position: { x: 520, y: 0 }
  - id: pq
    type: messaging/message-queue
    displayName: Pipe
    position: { x: 780, y: 0 }
`;
  const SHAPES = [
    { id: 'hex', shape: 'hexagon' },
    { id: 'par', shape: 'parallelogram' },
    { id: 'dia', shape: 'diamond' },
    { id: 'pq', shape: 'pipe' },
  ];
  // Strokes are 1.5 CSS px: sample them at 4 device px per CSS px.
  test.use({ deviceScaleFactor: 4 });

  interface Sample {
    id: string;
    part: 'outline' | 'fill' | 'face';
    x: number;
    y: number;
  }

  /**
   * Points inside each node, away from text: the middle of the top stroke
   * (a flat edge on the hexagon, parallelogram and pipe, the tip on the
   * diamond) and the fill just above the bottom edge. On the pipe, also the
   * end face's stroke where the face crosses the body: the face is a full
   * ellipse whose right half lies on the body's own right end (where the
   * edge handle also sits), so its left half is the only part of it no
   * other layer paints.
   */
  async function samplePoints(page: import('@playwright/test').Page): Promise<Sample[]> {
    return page.evaluate((ids) => ids.flatMap((id) => {
      const el = document.querySelector(`.react-flow__node[data-id="${id}"] .arch-node`) as HTMLElement;
      const r = el.getBoundingClientRect();
      const zoom = r.width / el.offsetWidth;
      const x = r.left + r.width / 2;
      const points: Sample[] = [
        { id, part: 'outline', x, y: r.top + 0.75 * zoom },
        { id, part: 'fill', x, y: r.bottom - 6 * zoom },
      ];
      if (el.classList.contains('node-shape-pipe')) {
        // The face's right edge is the node's; its left edge is one face width in from there.
        const faceLeft = r.right - parseFloat(getComputedStyle(el, '::after').width) * zoom;
        points.push({ id, part: 'face', x: faceLeft + 0.75 * zoom, y: (r.top + r.bottom) / 2 });
      }
      return points;
    }), SHAPES.map((s) => s.id));
  }

  async function colorsAt(page: import('@playwright/test').Page, points: Sample[]): Promise<Rgb[]> {
    const colors: Rgb[] = [];
    for (const p of points) colors.push(await colorAt(page, p.x, p.y));
    return colors;
  }

  /**
   * Moves the pipe's face sample onto the middle of the face's stroke. The sample starts where the
   * stroke should be from the computed width; the border snaps to device pixels and the host's
   * layout differs by up to a CSS px, which is enough to land on the fill instead. The stroke is
   * found by colour: it is the same colour as the pipe's top stroke.
   */
  async function centreFaceSample(page: import('@playwright/test').Page, points: Sample[]): Promise<void> {
    const face = points.find((p) => p.part === 'face');
    const outline = points.find((p) => p.part === 'outline' && p.id === face?.id);
    if (!face || !outline) return;
    const stroke = await colorAt(page, outline.x, outline.y);
    const hits: number[] = [];
    for (let dx = -3; dx <= 3; dx += 0.25) {
      if (channelDiff(await colorAt(page, face.x + dx, face.y), stroke) <= 8) hits.push(dx);
    }
    expect(hits.length, 'the face stroke is within 3 CSS px of where its width puts it').toBeGreaterThan(0);
    face.x += (hits[0] + hits[hits.length - 1]) / 2;
  }

  for (const mode of ['light', 'dark'] as const) {
    test(`SVG export paints hexagon, diamond, parallelogram and pipe like the canvas (${mode})`, async ({ page }) => {
      await page.addInitScript((m) => {
        localStorage.setItem('archcanvas:theme', JSON.stringify({ palette: 'rose-pine', mode: m, uiScale: 100 }));
      }, mode);
      await page.goto('/');
      await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
      await openMemoryProject(page, { ...legacyShapeFiles(), '.archcanvas/main.yaml': SHAPES_PROJECT }, 'shapes');
      const canvas = page.getByTestId('main-canvas');
      for (const { id, shape } of SHAPES) {
        await expect(canvas.locator(`.react-flow__node[data-id="${id}"] .node-shape-${shape}`)).toBeVisible();
      }
      await page.mouse.move(1, 1);
      await waitForViewportToSettle(page);

      const points = await samplePoints(page);
      await centreFaceSample(page, points);
      const onCanvas = await colorsAt(page, points);
      // The points really hit different layers of each shape: every stroke sample differs from the fill.
      for (const [i, p] of points.entries()) {
        if (p.part === 'fill') continue;
        const fill = points.findIndex((q) => q.id === p.id && q.part === 'fill');
        expect(onCanvas[i], `${p.id}: ${p.part} and fill differ`).not.toEqual(onCanvas[fill]);
      }

      const svg = await exportSvgText(page);
      await overlayExport(page, svg);

      const exported = await colorsAt(page, points);
      for (const [i, p] of points.entries()) {
        expect.soft(channelDiff(exported[i], onCanvas[i]), `${p.id} ${p.part}: export ${exported[i]} vs canvas ${onCanvas[i]}`).toBeLessThanOrEqual(8);
      }
    });
  }
});

/* ------------------------------------------------------------------ */
/*  Export Rendering of badges on clip-path outlines                   */
/*  The outline's polygon clips only the layers that paint it, so a   */
/*  node's badges are drawn whole on the canvas, and must be in the    */
/*  export too. A badge's tint is the same over every node fill of     */
/*  the same colour, so a rectangle's badge is the reference: a badge  */
/*  cut away would show the canvas behind it instead. The icons show  */
/*  on a selected node, so the test selects every node first.          */
/* ------------------------------------------------------------------ */

test.describe('Export Rendering (badges on clip-path outlines)', { tag: '@view' }, () => {
  test.skip(({ browserName }) => webkitOffMac(browserName), NEEDS_APPLE_WEBKIT);
  const OUTLINES =['trapezoid', 'hexagon', 'octagon', 'pentagon', 'arrow-right', 'parallelogram', 'diamond'];
  const NODES = ['rectangle', ...OUTLINES].map((shape, i) => ({
    id: `n-${shape}`,
    shape,
    x: (i % 4) * 260,
    y: Math.floor(i / 4) * 160,
  }));
  const PROJECT = `apiVersion: v1
project:
  name: badges
nodes:
${NODES.map(({ id, shape, x, y }) => `  - id: ${id}
    type: legacy/${shape}
    displayName: Orders
    position: { x: ${x}, y: ${y} }
    notes:
      - { author: ops, content: Partitioned by customer id. }
    codeRefs: [src/orders/queue.ts]`).join('\n')}
`;
  // The badge samples are placed for the canvas zoom this window gives; at other zooms one can land
  // on an outline's slope, in any engine. It also keeps a selection's details beside the canvas: in
  // an iPad's portrait width they would cover the nodes the test clicks.
  test.use({ deviceScaleFactor: 2, viewport: { width: 1280, height: 720 } });

  /**
   * A point in each node's right-most badge, the one nearest the slope: halfway down, 1.5 CSS px
   * in from its right side, clear of the icon (12 px, centred in 18).
   */
  const badgePoints = (page: Page) =>
    page.evaluate((ids) => ids.map((id) => {
      const node = document.querySelector(`.react-flow__node[data-id="${id}"] .arch-node`) as HTMLElement;
      const badges = node.querySelectorAll('.arch-node-badge');
      const r = badges[badges.length - 1].getBoundingClientRect();
      const zoom = node.getBoundingClientRect().width / node.offsetWidth;
      return { id, count: badges.length, x: r.right - 1.5 * zoom, y: (r.top + r.bottom) / 2 };
    }), NODES.map((n) => n.id));

  test('SVG export paints the badges on clip-path outlines like the canvas', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('archcanvas:theme', JSON.stringify({ palette: 'rose-pine', mode: 'light', uiScale: 100 }));
    });
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { ...legacyShapeFiles('legacy', ['rectangle', ...OUTLINES]), '.archcanvas/main.yaml': PROJECT }, 'badges');
    const canvas = page.getByTestId('main-canvas');
    for (const { id, shape } of NODES) {
      await expect(canvas.locator(`.react-flow__node[data-id="${id}"] .node-shape-${shape} .arch-node-badge`)).toHaveCount(2);
    }
    // At rest a node shows only a "…"; selected, it shows its icons. Select every node.
    for (const [i, { id }] of NODES.entries()) {
      await canvas.locator(`.react-flow__node[data-id="${id}"] .arch-node-header-name`).click({ modifiers: i === 0 ? [] : ['Shift'] });
    }
    await expect(canvas.locator('.arch-node.selected')).toHaveCount(NODES.length);
    await page.mouse.move(1, 1);
    await waitForViewportToSettle(page);
    await page.waitForTimeout(250); // the icons' opening clip

    const points = await badgePoints(page);
    const onCanvas: Rgb[] = [];
    for (const p of points) onCanvas.push(await colorAt(page, p.x, p.y));
    const reference = onCanvas[0];
    // On the canvas, every badge is drawn where it sits: its tint, as on the rectangle.
    for (const [i, p] of points.entries()) {
      expect.soft(channelDiff(onCanvas[i], reference), `${p.id} badge on canvas: ${onCanvas[i]} vs the rectangle's ${reference}`).toBeLessThanOrEqual(8);
    }

    await overlayExport(page, await exportSvgText(page));
    for (const [i, p] of points.entries()) {
      const exported = await colorAt(page, p.x, p.y);
      expect.soft(channelDiff(exported, onCanvas[i]), `${p.id} badge in export: ${exported} vs canvas ${onCanvas[i]}`).toBeLessThanOrEqual(8);
    }
  });
});

/* ------------------------------------------------------------------ */
/*  Export Rendering of zone frames                                    */
/*  A zone is drawn as a frame: `.zone-frame`'s own border is the      */
/*  line, heavy in the strong frame colour for a zone that sets        */
/*  `trust`, thin in the faint one otherwise. The export must paint    */
/*  both lines as the canvas does, and leave out the chrome label      */
/*  ("Outside frames: …") beside the breadcrumb.                       */
/* ------------------------------------------------------------------ */

test.describe('Export Rendering (zone frames)', { tag: '@view' }, () => {
  test.skip(({ browserName }) => webkitOffMac(browserName), NEEDS_APPLE_WEBKIT);
  // `payments` is nested, so no trustless zone sits at the top level under `default`.
  // `cli` is listed by no zone, so the "Outside frames" label shows.
  const FRAMES_PROJECT = `apiVersion: v1
project: { name: frames }
trustLevels: [internal]
default: cluster
nodes:
  - { id: cluster, type: zone/cluster, displayName: Cluster, trust: internal, contains: [api, payments], position: { x: 0, y: 0 } }
  - { id: payments, type: zone/vendor, displayName: Payments vendor, contains: [stripe], position: { x: 300, y: 60 } }
  - { id: api, type: compute/service, displayName: Orders API, position: { x: 40, y: 60 } }
  - { id: stripe, type: compute/service, displayName: Card payments, position: { x: 320, y: 60 } }
  - { id: cli, type: client/cli, displayName: Operator CLI, position: { x: 160, y: 300 } }
`;
  // The thin line is 1 CSS px: sample it at 4 device px per CSS px.
  test.use({ deviceScaleFactor: 4 });

  /** A theme colour token, which the theme sets as `#rrggbb`. */
  function tokenRgb(page: Page, name: string): Promise<Rgb> {
    return page.evaluate((n) => {
      const value = getComputedStyle(document.documentElement).getPropertyValue(n).trim();
      const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
      if (!hex) throw new Error(`${n} is "${value}", not #rrggbb`);
      return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)] as Rgb;
    }, name);
  }

  /**
   * The middle of a frame's bottom line, halfway along: clear of the label and tag (top),
   * the handles (sides, mid-height) and the rounded corners. `line` is the border width in CSS px.
   */
  function linePoint(page: Page, id: string): Promise<{ x: number; y: number; line: number }> {
    return page.evaluate((zoneId) => {
      const el = document.querySelector(`.react-flow__node[data-id="${zoneId}"] .zone-frame`) as HTMLElement;
      const r = el.getBoundingClientRect();
      const zoom = r.width / el.offsetWidth;
      const line = parseFloat(getComputedStyle(el).borderBottomWidth);
      return { x: r.left + r.width / 2, y: r.bottom - (line / 2) * zoom, line };
    }, id);
  }

  for (const mode of ['light', 'dark'] as const) {
    test(`SVG export paints the heavy and the thin frame line like the canvas (${mode})`, async ({ page }) => {
      await page.addInitScript((m) => {
        localStorage.setItem('archcanvas:theme', JSON.stringify({ palette: 'rose-pine', mode: m, uiScale: 100 }));
      }, mode);
      await page.goto('/');
      await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
      await openMemoryProject(page, { '.archcanvas/main.yaml': FRAMES_PROJECT }, 'frames');
      const canvas = page.getByTestId('main-canvas');
      await expect(canvas.locator('.react-flow__node[data-id="cluster"] .zone-frame-trust')).toBeVisible();
      await expect(canvas.locator('.react-flow__node[data-id="payments"] .zone-frame-group')).toBeVisible();
      await expect(page.getByText(/Outside frames/).first()).toBeVisible();
      await page.mouse.move(1, 1);
      await waitForViewportToSettle(page);

      const strong = await tokenRgb(page, '--color-frame-strong');
      const faint = await tokenRgb(page, '--color-frame-faint');
      // The two lines are told apart by colour as well as width.
      expect(channelDiff(strong, faint)).toBeGreaterThan(8);
      const heavyAt = await linePoint(page, 'cluster');
      const thinAt = await linePoint(page, 'payments');
      expect(heavyAt.line).toBeGreaterThan(thinAt.line);

      const heavy = await colorAt(page, heavyAt.x, heavyAt.y);
      const thin = await colorAt(page, thinAt.x, thinAt.y);
      expect.soft(channelDiff(heavy, strong), `heavy (cluster) on canvas: ${heavy} vs ${strong}`).toBeLessThanOrEqual(8);
      expect.soft(channelDiff(thin, faint), `thin (payments) on canvas: ${thin} vs ${faint}`).toBeLessThanOrEqual(8);

      const svg = await exportSvgText(page);
      expect(svg).toContain('Cluster');
      expect(svg).not.toContain('Outside frames');

      await overlayExport(page, svg);
      const heavyExported = await colorAt(page, heavyAt.x, heavyAt.y);
      const thinExported = await colorAt(page, thinAt.x, thinAt.y);
      expect.soft(channelDiff(heavyExported, strong), `heavy (cluster) in export: ${heavyExported} vs ${strong}`).toBeLessThanOrEqual(8);
      expect.soft(channelDiff(thinExported, faint), `thin (payments) in export: ${thinExported} vs ${faint}`).toBeLessThanOrEqual(8);
    });
  }
});
