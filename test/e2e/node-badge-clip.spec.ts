import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';
import { legacyShapeFiles } from './helpers/legacyShapes';
import { openMemoryProject } from './helpers/memoryProject';
import { clearanceInside, outlinePolygon } from './helpers/outline';
import { channelDiff, colorAt, type Rgb } from './helpers/pixels';

/**
 * The outlines drawn with a clip-path clip only the layers that paint them, never the node, so a
 * node's metadata badges and connection handles are drawn whole. Where the outline slopes away at
 * the top right, the badges move in along the slope, so each one sits inside the outline.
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

const WITH_BADGES = {
  notes: [{ author: 'ops', content: 'Partitioned by customer id.' }],
  codeRefs: ['src/orders/queue.ts'],
};

async function addNode(page: Page, id: string, type: string, position = { x: 200, y: 200 }) {
  await page.evaluate(
    ({ id, type, position, extra }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__archcanvas_graphStore__.getState().addNode('__root__', {
        id,
        type,
        displayName: 'Orders',
        position,
        ...extra,
      });
    },
    { id, type, position, extra: WITH_BADGES },
  );
  const node = page.locator(`.react-flow__node[data-id="${id}"] .arch-node`);
  await expect(node.locator('.arch-node-badge')).toHaveCount(2);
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

/** Asserts every badge, drawn with its rounded corners, lies inside the outline's polygon. */
async function expectBadgesInside(node: Locator, label: string) {
  const polygon = await outlinePolygon(node);
  for (const [i, { box, radius }] of (await badgeBoxes(node)).entries()) {
    const clearance = clearanceInside(polygon, box, radius);
    expect(clearance, `${label}: badge ${i + 1} clears the outline by ${clearance.toFixed(2)} px`).toBeGreaterThanOrEqual(0);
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

test.describe('Clip-path outlines: badges and handles are drawn whole', () => {
  // Handles are 6 CSS px: read them at 4 device px per CSS px.
  test.use({ deviceScaleFactor: 4 });

  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await openMemoryProject(
      page,
      {
        ...legacyShapeFiles('legacy', CLIP_SHAPES),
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
      await addNode(page, id, `legacy/${shape}`, { x: (i % 4) * 260, y: Math.floor(i / 4) * 160 });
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
        ([source, target]) => {
          const edge = [...document.querySelectorAll('.react-flow__edge')].find(
            (e) => e.getAttribute('data-id')?.includes(source) && e.getAttribute('data-id')?.includes(target),
          );
          const path = edge!.querySelector('path.react-flow__edge-path') as SVGPathElement;
          const m = path.getScreenCTM()!;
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
        [from.id, to.id],
      );
      for (const k of [0, 1]) {
        expect(Math.abs(ends.start[k] - ends.sourceSide[k]), `${from.shape} → ${to.shape}: start`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(ends.end[k] - ends.targetSide[k]), `${from.shape} → ${to.shape}: end`).toBeLessThanOrEqual(0.5);
      }
    }
  });
});
