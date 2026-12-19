import { expect } from "@playwright/test";
import { test } from "../e2e/helpers/offlineRegistry";
import { gotoApp } from "../e2e/e2e-helpers";
import { LEGACY_SHAPES, legacyShapeFiles } from "../e2e/helpers/legacyShapes";
import { openMemoryProject } from "../e2e/helpers/memoryProject";

/**
 * Visual regression tests for node hover states.
 *
 * Covers every outline in default, hover, and selected states:
 *   - the outlines built-in types use (rectangle, cylinder, pipe, stadium), and the container;
 *   - the outlines only custom types still use (hexagon, parallelogram, cloud, document, diamond),
 *     through project-local NodeDefs `legacy/<shape>` in an in-memory project's
 *     `.archcanvas/nodedefs/`, loaded the way the app loads a project's own types.
 * Plus a pipe with a long name, and one with metadata badges: its text and its badges must stay
 * clear of the end face.
 * Uses toHaveScreenshot() for pixel-level comparison against baselines; each baseline is named
 * after the outline it shows.
 *
 * All nodes are added via the store with explicit positions, at zoom 1, for deterministic
 * rendering. (A project opened with nodes would be framed to fit, at a zoom that depends on
 * every node on it.)
 *
 * Baseline management:
 *   npm run test:visual-update   — regenerate snapshots
 *   npm run test:visual          — compare against baselines
 */

interface ShapeNode {
  shape: string;
  type: string;
  displayName: string;
}

// Outlines of built-in types. Each node is placed at a fixed position.
const BUILT_IN_SHAPE_NODES: ShapeNode[] = [
  { shape: "rectangle", type: "compute/service", displayName: "Service" },
  { shape: "cylinder", type: "data/database", displayName: "Database" },
  { shape: "pipe", type: "messaging/message-queue", displayName: "Message Queue" },
  { shape: "stadium", type: "network/api-gateway", displayName: "API Gateway" },
];

// Outlines only custom types use: one project-local type per outline.
const LEGACY_SHAPE_NODES: ShapeNode[] = LEGACY_SHAPES.map((shape) => ({
  shape,
  type: `legacy/${shape}`,
  displayName: shape[0].toUpperCase() + shape.slice(1),
}));

/** The project the legacy types live in. It holds an entity, as a project with nothing in it opens onboarding. */
const NO_NODES = `apiVersion: v1
project:
  name: legacy
entities:
  - name: Outline
`;

/**
 * Add a single node to the canvas via the store with a fixed position.
 * `extra` holds any further node fields, such as notes or codeRefs.
 */
async function addNodeViaStore(
  page: import("@playwright/test").Page,
  nodeId: string,
  type: string,
  displayName: string,
  position: { x: number; y: number } = { x: 200, y: 200 },
  extra: Record<string, unknown> = {},
) {
  await page.evaluate(
    ({ nodeId, type, displayName, position, extra }) => {
      const graphStore = (window as any).__archcanvas_graphStore__;
      graphStore.getState().addNode("__root__", {
        id: nodeId,
        type,
        displayName,
        position,
        ...extra,
      });
    },
    { nodeId, type, displayName, position, extra },
  );
  await page.waitForTimeout(300);
}

/**
 * Get the ReactFlow node element for a given node shape.
 */
function nodeLocator(page: import("@playwright/test").Page, shape: string) {
  return page.locator(`.react-flow__node .node-shape-${shape}`);
}

/** The default, hover and selected screenshots of each node. */
function shapeStateTests(nodes: ShapeNode[]) {
  for (const { shape, type, displayName } of nodes) {
    test(`${shape}: default state`, async ({ page }) => {
      await addNodeViaStore(page, `test-${shape}`, type, displayName);
      const node = nodeLocator(page, shape);
      await expect(node).toBeVisible();
      await expect(node).toHaveScreenshot(`${shape}-default.png`);
    });

    test(`${shape}: hover state`, async ({ page }) => {
      await addNodeViaStore(page, `test-${shape}`, type, displayName);
      const node = nodeLocator(page, shape);
      await expect(node).toBeVisible();
      await node.hover({ force: true });
      // Allow transition to complete (150ms + buffer)
      await page.waitForTimeout(250);
      await expect(node).toHaveScreenshot(`${shape}-hover.png`);
    });

    test(`${shape}: selected state (hover suppressed)`, async ({ page }) => {
      await addNodeViaStore(page, `test-${shape}`, type, displayName);
      const node = nodeLocator(page, shape);
      await expect(node).toBeVisible();

      // Click to select, then hover over it
      await node.click();
      await page.waitForTimeout(100);
      await node.hover({ force: true });
      await page.waitForTimeout(250);

      // Should show selected style, not hover style
      await expect(node).toHaveScreenshot(`${shape}-selected.png`);
    });
  }
}

test.describe("Node hover states — visual regression", () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
  });

  // -----------------------------------------------------------------------
  // Outlines of built-in types: default, hover, selected states
  // -----------------------------------------------------------------------

  shapeStateTests(BUILT_IN_SHAPE_NODES);

  test("pipe: a long name stays clear of the end face", async ({ page }) => {
    await addNodeViaStore(page, "test-pipe", "messaging/message-queue", "Order events dead-letter queue (retries)");
    const node = nodeLocator(page, "pipe");
    await expect(node).toBeVisible();
    await expect(node).toHaveScreenshot("pipe-long-name.png");
  });

  test("pipe: the metadata badges stay clear of the end face", async ({ page }) => {
    await addNodeViaStore(page, "test-pipe", "messaging/message-queue", "Orders", undefined, {
      notes: [{ author: "ops", content: "Partitioned by customer id." }],
      codeRefs: ["src/orders/queue.ts"],
    });
    const node = nodeLocator(page, "pipe");
    await expect(node.locator(".arch-node-badge")).toHaveCount(2);
    // Selected, the node shows its icons in place of the "…".
    await node.click();
    await page.mouse.move(1, 1);
    await expect(node.locator(".arch-node-badge").first()).toBeVisible();
    await page.waitForTimeout(250);

    // The face (::after) is flush with the node's right edge. It takes no pointer events, so a
    // hit-test would find a hidden badge anyway; compare the boxes instead.
    const { badgesRight, faceLeft } = await node.evaluate((el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      const zoom = r.width / el.offsetWidth;
      return {
        badgesRight: el.querySelector(".arch-node-badges")!.getBoundingClientRect().right,
        faceLeft: r.right - parseFloat(getComputedStyle(el, "::after").width) * zoom,
      };
    });
    expect(badgesRight).toBeLessThanOrEqual(faceLeft);

    // Badges hidden under the face differ from this baseline in only ~50 pixels, under the
    // suite's 1% allowance, so this one allows 10.
    await expect(node).toHaveScreenshot("pipe-badges.png", { maxDiffPixels: 10 });
  });

  // -----------------------------------------------------------------------
  // Container shape — uses shape: container
  // -----------------------------------------------------------------------

  test("container: default state", async ({ page }) => {
    await addNodeViaStore(page, "test-container", "compute/container", "Test Container");
    const node = nodeLocator(page, "container");
    await expect(node).toBeVisible();
    await expect(node).toHaveScreenshot("container-default.png");
  });

  test("container: hover state", async ({ page }) => {
    await addNodeViaStore(page, "test-container", "compute/container", "Test Container");
    const node = nodeLocator(page, "container");
    await expect(node).toBeVisible();
    await node.hover({ force: true });
    await page.waitForTimeout(250);
    await expect(node).toHaveScreenshot("container-hover.png");
  });

  test("container: selected state (hover suppressed)", async ({ page }) => {
    await addNodeViaStore(page, "test-container", "compute/container", "Test Container");
    const node = nodeLocator(page, "container");
    await expect(node).toBeVisible();
    await node.click();
    await page.waitForTimeout(100);
    await node.hover({ force: true });
    await page.waitForTimeout(250);
    await expect(node).toHaveScreenshot("container-selected.png");
  });

  // -----------------------------------------------------------------------
  // Multi-node canvas: verify hover on one node doesn't affect others
  // -----------------------------------------------------------------------

  test("multi-node: hover isolation", async ({ page }) => {
    // Add two nodes with explicit positions so they don't overlap
    await addNodeViaStore(page, "svc-1", "compute/service", "Service A", { x: 50, y: 50 });
    await addNodeViaStore(page, "db-1", "data/database", "Database B", { x: 350, y: 50 });

    const rectangle = nodeLocator(page, "rectangle");
    const cylinder = nodeLocator(page, "cylinder");

    await expect(rectangle).toBeVisible();
    await expect(cylinder).toBeVisible();

    // Hover over rectangle — cylinder should stay in default state
    await rectangle.hover({ force: true });
    await page.waitForTimeout(250);

    await expect(rectangle).toHaveScreenshot("multi-rectangle-hover.png");
    await expect(cylinder).toHaveScreenshot("multi-cylinder-default.png");
  });
});

// -------------------------------------------------------------------------
// Outlines only custom types use: project-local NodeDefs
// -------------------------------------------------------------------------

test.describe("Node hover states — visual regression (custom-type outlines)", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { ...legacyShapeFiles(), ".archcanvas/main.yaml": NO_NODES }, "legacy");
  });

  shapeStateTests(LEGACY_SHAPE_NODES);
});

// -------------------------------------------------------------------------
// Clip-path outlines with metadata badges
// -------------------------------------------------------------------------

/** The outlines drawn with a clip-path. Their polygon clips only the layers that paint them. */
const CLIP_SHAPES = ["trapezoid", "hexagon", "octagon", "pentagon", "arrow-right", "parallelogram", "diamond"];

/** A custom outline: the NodeDef gives its own polygon. */
const PENNANT_NODEDEF = `kind: NodeDef
apiVersion: v1
metadata:
  name: pennant
  namespace: legacy
  version: 1.0.0
  displayName: pennant
  description: A custom type drawn with its own polygon.
  icon: Boxes
  shape:
    clipPath: "polygon(0 0, 100% 0, 100% 70%, 50% 100%, 0 70%)"
spec: {}
`;

test.describe("Clip-path outlines with metadata badges — visual regression", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(
      page,
      {
        ...legacyShapeFiles("legacy", CLIP_SHAPES),
        ".archcanvas/nodedefs/legacy-pennant.yaml": PENNANT_NODEDEF,
        ".archcanvas/main.yaml": NO_NODES,
      },
      "legacy",
    );
  });

  const BADGES = {
    notes: [{ author: "ops", content: "Partitioned by customer id." }],
    codeRefs: ["src/orders/queue.ts"],
  };

  // Both badges sit inside the outline, and the handles show whole. A badge cut or moved differs
  // from these baselines in hundreds of pixels; the suite's 1% allowance would hide a small one,
  // so these allow 10.
  for (const shape of [...CLIP_SHAPES, "custom"]) {
    const type = shape === "custom" ? "legacy/pennant" : `legacy/${shape}`;

    test(`${shape} with badges: default state`, async ({ page }) => {
      await addNodeViaStore(page, `test-${shape}`, type, "Orders", undefined, BADGES);
      const node = nodeLocator(page, shape);
      await expect(node.locator(".arch-node-badge")).toHaveCount(2);
      await page.mouse.move(1, 1);
      await expect(node).toHaveScreenshot(`${shape}-badges-default.png`, { maxDiffPixels: 10 });
    });

    test(`${shape} with badges: selected state`, async ({ page }) => {
      await addNodeViaStore(page, `test-${shape}`, type, "Orders", undefined, BADGES);
      const node = nodeLocator(page, shape);
      await expect(node.locator(".arch-node-badge")).toHaveCount(2);
      await node.click();
      await page.waitForTimeout(100);
      await node.hover({ force: true });
      await page.waitForTimeout(250);
      await expect(node).toHaveScreenshot(`${shape}-badges-selected.png`, { maxDiffPixels: 10 });
    });
  }
});
