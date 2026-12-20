import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';
import { legacyShapeFiles } from './helpers/legacyShapes';
import { openMemoryProject } from './helpers/memoryProject';
import { clearanceInside, outlinePolygon } from './helpers/outline';
import { channelDiff, colorAt, type Rgb } from './helpers/pixels';
import { screenMatrix } from './helpers/svgScreen';

/**
 * The outlines drawn with a clip-path clip only the layers that paint them, never the node, so a
 * node's metadata badges and connection handles are drawn whole. Where the outline slopes away at
 * the top right, the badges move in along the slope, so each one sits inside the outline. A slanted
 * corner is the same size on a wide node as on a narrow one, so the badges and the node's text stay
 * inside however long its name is.
 *
 * The outline's extent is read from the polygon its layer is clipped to. The node itself is not
 * clipped, so a hit-test would find it anywhere in its box and prove nothing.
 */

const CLIP_SHAPES = ['trapezoid', 'hexagon', 'octagon', 'pentagon', 'arrow-right', 'parallelogram', 'diamond'] as const;

/** A custom outline: the NodeDef gives its own polygon, here square at the top right. */
const CUSTOM_CLIP = 'polygon(0 0, 100% 0, 100% 70%, 50% 100%, 0 70%)';
const CUSTOM_NODEDEF = `kind: NodeDef
apiVersion: v1
metadata:
  name: pennant
  namespace: legacy
  version: 1.0.0
  displayName: pennant
  description: A custom type drawn with its own polygon.
  icon: Boxes
  shape:
    clipPath: "${CUSTOM_CLIP}"
spec: {}
`;

/** A project with no nodes; it holds an entity, as a project with nothing in it opens onboarding. */
const NO_NODES = `apiVersion: v1
project:
  name: badge-clip
entities:
  - name: Outline
`;

/** The slanted outlines whose corners are a fixed size, so a wider node keeps a short node's corners. */
const FIXED_CORNER_SHAPES = ['trapezoid', 'hexagon', 'octagon', 'arrow-right', 'parallelogram'] as const;
/** Every outline with a slanted corner, the pentagon included. The diamond's slopes grow with its width. */
const SLANTED_SHAPES = ['trapezoid', 'hexagon', 'octagon', 'pentagon', 'arrow-right', 'parallelogram'] as const;

const SHORT_NAME = 'Orders';
const LONG_NAME = 'Order events dead-letter queue (retries)';
const NAMES = [['short name', SHORT_NAME], ['long name', LONG_NAME]] as const;

/**
 * One type per outline, each declaring two arguments. A node that sets both shows two key-argument
 * lines, which makes it about 35px taller; one that sets neither looks as with no arguments declared.
 */
const SHAPE_FILES = Object.fromEntries(
  Object.entries(legacyShapeFiles('legacy', CLIP_SHAPES)).map(([path, yaml]) => [
    path,
    yaml.replace(
      'spec: {}\n',
      `spec:
  args:
    - name: engine
      type: string
    - name: replicas
      type: number
`,
    ),
  ]),
);
const KEY_ARGS = { engine: 'postgres', replicas: 3 };

const WITH_BADGES = {
  notes: [{ author: 'ops', content: 'Partitioned by customer id.' }],
  codeRefs: ['src/orders/queue.ts'],
};

async function addNode(
  page: Page,
  id: string,
  type: string,
  { position = { x: 200, y: 200 }, name = SHORT_NAME, badges = true, tall = false } = {},
) {
  await page.evaluate(
    ({ id, type, position, name, extra }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__archcanvas_graphStore__.getState().addNode('__root__', {
        id,
        type,
        displayName: name,
        position,
        ...extra,
      });
    },
    { id, type, position, name, extra: { ...(badges ? WITH_BADGES : {}), ...(tall ? { args: KEY_ARGS } : {}) } },
  );
  const node = page.locator(`.react-flow__node[data-id="${id}"] .arch-node`);
  // ReactFlow keeps a new node hidden until it has measured it; pixels read before then show the canvas.
  await expect(node).toBeVisible();
  const title = node.locator('.arch-node-header-name');
  await expect(title).toHaveText(name);
  await expect(node.locator('.arch-node-badge')).toHaveCount(badges ? 2 : 0);
  await expect(node.locator('.arch-node-key-arg')).toHaveCount(tall ? 2 : 0);
  // The whole name is drawn: a long one widens the node instead of being cut short.
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth), `"${name}" is drawn in full`).toBe(true);
  return node;
}

/** Each badge's box (page px) and corner radius (page px). */
const badgeBoxes = (node: Locator) =>
  node.locator('.arch-node-badge').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const node = el.closest('.arch-node') as HTMLElement;
      const zoom = node.getBoundingClientRect().width / node.offsetWidth;
      return {
        box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        radius: parseFloat(getComputedStyle(el).borderTopLeftRadius) * zoom,
      };
    }),
  );

/** The box (page px) of the "…" a node shows at rest: the glyph as drawn. */
const restMarkBox = (node: Locator) =>
  node.locator('.arch-node-badge-more svg').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  });

/**
 * Asserts the corner lies inside the outline's polygon in both its states: at rest, the "…";
 * open (here, with the node selected), every icon, drawn with its rounded corners.
 */
async function expectBadgesInside(node: Locator, label: string) {
  const rest = clearanceInside(await outlinePolygon(node), await restMarkBox(node), 0);
  expect(rest, `${label}: the "…" clears the outline by ${rest.toFixed(2)} px`).toBeGreaterThanOrEqual(0);

  await node.locator('.arch-node-header-name').click();
  await expect(node).toHaveClass(/\bselected\b/);
  await node.page().mouse.move(1, 1);
  await expect(node.locator('.arch-node-badge').first()).toBeVisible();
  await node.page().waitForTimeout(250); // the opening clip
  const polygon = await outlinePolygon(node);
  for (const [i, { box, radius }] of (await badgeBoxes(node)).entries()) {
    const clearance = clearanceInside(polygon, box, radius);
    expect(clearance, `${label}: badge ${i + 1} clears the outline by ${clearance.toFixed(2)} px`).toBeGreaterThanOrEqual(0);
  }
}

/**
 * The box (page px) of each line of text the node draws: its title (with the type's icon), its type
 * label, and any key-argument or child-summary lines. A line's box spans its text, not the row it
 * sits in, and stops where an ancestor with hidden overflow cuts the text off.
 */
const textLineBoxes = (node: Locator) =>
  node.evaluate((el: HTMLElement) => {
    const lines = el.querySelectorAll<HTMLElement>(
      ':scope > .arch-node-header, :scope > .arch-node-type, .arch-node-key-arg, .arch-node-child-summary',
    );
    return [...lines].map((line) => {
      let box: { left: number; top: number; right: number; bottom: number } | null = null;
      const include = (r: DOMRect, from: Element) => {
        let b = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        for (let a: Element | null = from; a; a = a === line ? null : a.parentElement) {
          if (getComputedStyle(a).overflowX === 'visible') continue;
          const c = a.getBoundingClientRect();
          b = {
            left: Math.max(b.left, c.left),
            top: Math.max(b.top, c.top),
            right: Math.min(b.right, c.right),
            bottom: Math.min(b.bottom, c.bottom),
          };
        }
        if (b.right <= b.left || b.bottom <= b.top) return;
        box = box
          ? {
              left: Math.min(box.left, b.left),
              top: Math.min(box.top, b.top),
              right: Math.max(box.right, b.right),
              bottom: Math.max(box.bottom, b.bottom),
            }
          : b;
      };
      const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let t = texts.nextNode(); t; t = texts.nextNode()) {
        if (!t.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(t);
        for (const r of range.getClientRects()) include(r, t.parentElement!);
      }
      for (const icon of line.querySelectorAll('svg')) include(icon.getBoundingClientRect(), icon);
      return { line: line.className, box: box! };
    });
  });

/**
 * Asserts every line of the node's text lies inside the outline's inner edge, so no text is drawn
 * on or past the outline.
 */
async function expectTextInside(node: Locator, label: string) {
  const inner = await outlinePolygon(node, 'inner');
  const lines = await textLineBoxes(node);
  expect(lines.map((l) => l.line.split(' ')[0])).toEqual(expect.arrayContaining(['arch-node-header', 'arch-node-type']));
  for (const { line, box } of lines) {
    const clearance = clearanceInside(inner, box, 0);
    expect.soft(clearance, `${label}: ${line} clears the outline by ${clearance.toFixed(2)} px`).toBeGreaterThanOrEqual(0);
  }
}

/**
 * Asserts the node is not clipped and each handle paints its own colour at its centre and 1 CSS px
 * either side, one inside the node's box and one outside it. The handle is a 6px dot with a 1px
 * ring, so its fill reaches 2px from the centre.
 */
async function expectHandlesVisible(page: Page, node: Locator, label: string) {
  const handles = await node.locator('.react-flow__handle').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const zoom = r.width / (el as HTMLElement).offsetWidth;
      const rgb = getComputedStyle(el).backgroundColor.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, step: zoom, rgb };
    }),
  );
  expect(handles).toHaveLength(2);
  for (const [i, h] of handles.entries()) {
    for (const dx of [-h.step, 0, h.step]) {
      const seen = await colorAt(page, h.x + dx, h.y);
      expect.soft(
        channelDiff(seen, h.rgb as Rgb),
        `${label}: handle ${i + 1} at ${dx.toFixed(1)} px from its centre shows ${seen}, not its own ${h.rgb}`,
      ).toBeLessThanOrEqual(8);
    }
  }
  expect.soft(await node.evaluate((el) => getComputedStyle(el).clipPath), `${label}: the node itself is not clipped`).toBe('none');
}

test.describe('Clip-path outlines: badges and handles are drawn whole', { tag: '@view' }, () => {
  // Handles are 6 CSS px: read them at 4 device px per CSS px.
  test.use({ deviceScaleFactor: 4 });

  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await openMemoryProject(
      page,
      {
        ...SHAPE_FILES,
        '.archcanvas/nodedefs/legacy-pennant.yaml': CUSTOM_NODEDEF,
        '.archcanvas/main.yaml': NO_NODES,
      },
      'badge-clip',
    );
    await page.mouse.move(1, 1);
  });

  for (const shape of CLIP_SHAPES) {
    test(`${shape}: both badges are fully inside the outline`, async ({ page }) => {
      const node = await addNode(page, 'badged', `legacy/${shape}`);
      await expect(node).toHaveClass(new RegExp(`\\bnode-shape-${shape}\\b`));
      await expectBadgesInside(node, shape);
    });

    test(`${shape}: handles are visible`, async ({ page }) => {
      const node = await addNode(page, 'badged', `legacy/${shape}`);
      await expect(node).toHaveClass(new RegExp(`\\bnode-shape-${shape}\\b`));
      await expectHandlesVisible(page, node, shape);
    });
  }

  // A long name widens the node, and key-argument lines make it taller. The slanted corners keep the
  // size they have on a short node either way, so the badges, placed in px from the right edge, stay
  // inside.
  for (const shape of FIXED_CORNER_SHAPES) {
    test(`${shape}: both badges are inside the outline with a long name`, async ({ page }) => {
      const node = await addNode(page, 'badged', `legacy/${shape}`, { name: LONG_NAME });
      await expect(node).toHaveClass(new RegExp(`\\bnode-shape-${shape}\\b`));
      await expectBadgesInside(node, `${shape}, long name`);
    });

    for (const [width, name] of NAMES) {
      test(`${shape}: both badges are inside the outline on a tall node (${width})`, async ({ page }) => {
        const node = await addNode(page, 'badged', `legacy/${shape}`, { name, tall: true });
        await expect(node).toHaveClass(new RegExp(`\\bnode-shape-${shape}\\b`));
        await expectBadgesInside(node, `${shape}, tall, ${width}`);
      });
    }
  }

  for (const shape of SLANTED_SHAPES) {
    for (const [width, name] of NAMES) {
      for (const badges of [false, true]) {
        for (const tall of [false, true]) {
          const variant = `${width}, ${badges ? 'two badges' : 'no badges'}${tall ? ', two key-arg lines' : ''}`;
          test(`${shape}: the node's text is inside the outline (${variant})`, async ({ page }) => {
            const node = await addNode(page, 'n', `legacy/${shape}`, { name, badges, tall });
            await expect(node).toHaveClass(new RegExp(`\\bnode-shape-${shape}\\b`));
            await expectTextInside(node, `${shape} (${variant})`);
          });
        }
      }
    }
  }

  test('custom polygon: the outline is the NodeDef polygon, and the badges keep the corner, whole', async ({ page }) => {
    const node = await addNode(page, 'badged', 'legacy/pennant');
    await expect(node).toHaveClass(/\bnode-shape-custom\b/);

    // The NodeDef's polygon draws the outline; the node itself is never clipped by it.
    const corners = await outlinePolygon(node);
    expect(corners).toHaveLength(5);
    // The strip stays in the corner every outline without a slope there uses: 4px in from the top right.
    const { right, top } = await node.evaluate((el: HTMLElement) => {
      const n = el.getBoundingClientRect();
      const s = el.querySelector('.arch-node-badges')!.getBoundingClientRect();
      const zoom = n.width / el.offsetWidth;
      return { right: (n.right - s.right) / zoom, top: (s.top - n.top) / zoom };
    });
    expect(right).toBeCloseTo(4, 1);
    expect(top).toBeCloseTo(4, 1);
    // This polygon is square at the top right, so the corner is inside it.
    await expectBadgesInside(node, 'custom');
    await expectHandlesVisible(page, node, 'custom');
  });

  test('edges start and end at the handles of clip-path outlines', async ({ page }) => {
    const ids = CLIP_SHAPES.map((shape, i) => ({ id: `n${i}`, shape }));
    for (const [i, { id, shape }] of ids.entries()) {
      await addNode(page, id, `legacy/${shape}`, { position: { x: (i % 4) * 260, y: Math.floor(i / 4) * 160 } });
    }
    await page.evaluate((pairs) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const graph = (window as any).__archcanvas_graphStore__.getState();
      for (const [from, to] of pairs) graph.addEdge('__root__', { from: { node: from }, to: { node: to } });
    }, ids.slice(1).map(({ id }, i) => [ids[i].id, id]));
    await expect(page.locator('.react-flow__edge')).toHaveCount(ids.length - 1);

    for (let i = 1; i < ids.length; i++) {
      const [from, to] = [ids[i - 1], ids[i]];
      const ends = await page.evaluate(
        ([source, target, screenMatrixOf]) => {
          const edge = [...document.querySelectorAll('.react-flow__edge')].find(
            (e) => e.getAttribute('data-id')?.includes(source) && e.getAttribute('data-id')?.includes(target),
          );
          const path = edge!.querySelector('path.react-flow__edge-path') as SVGPathElement;
          const m = screenMatrixOf(path);
          const at = (len: number) => new DOMPoint(path.getPointAtLength(len).x, path.getPointAtLength(len).y).matrixTransform(m);
          const handle = (id: string, kind: string) =>
            document.querySelector(`.react-flow__node[data-id="${id}"] .react-flow__handle.${kind}`)!.getBoundingClientRect();
          const out = handle(source, 'source');
          const into = handle(target, 'target');
          const start = at(0);
          const end = at(path.getTotalLength());
          return {
            start: [start.x, start.y],
            end: [end.x, end.y],
            // An edge leaves a source handle on the right from its outer side, and enters a target on the left the same way.
            sourceSide: [out.right, out.top + out.height / 2],
            targetSide: [into.left, into.top + into.height / 2],
          };
        },
        [from.id, to.id, await screenMatrix(page)] as const,
      );
      for (const k of [0, 1]) {
        expect(Math.abs(ends.start[k] - ends.sourceSide[k]), `${from.shape} → ${to.shape}: start`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(ends.end[k] - ends.targetSide[k]), `${from.shape} → ${to.shape}: end`).toBeLessThanOrEqual(0.5);
      }
    }
  });
});
