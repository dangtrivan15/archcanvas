import { expect, type Page } from "@playwright/test";
import { test } from "../e2e/helpers/offlineRegistry";
import { openMemoryProject } from "../e2e/helpers/memoryProject";

/**
 * Visual regression tests for zone frames, in light and dark (default palette).
 *
 * A zone is drawn as a frame round its members: a heavy line for a zone that sets `trust`,
 * a thin one otherwise, and a label top left. The screenshots pin the look; a box check pins
 * the padding (24 px on the sides and bottom, a 36 px label band on top).
 *
 * The project opens with no nodes, so there is no fit and every frame draws at zoom 1; the
 * nodes are then added through the store.
 *
 * Baseline management:
 *   npm run test:visual -- test/visual/zone-frames.spec.ts --update-snapshots   — regenerate these snapshots
 *   npm run test:visual                                                         — compare against baselines
 * The file goes before the flag: `--update-snapshots` takes an optional mode, so a path after it is read as one.
 */

/** A project with nothing in it opens onboarding, so this one holds an entity. */
const NO_NODES = `apiVersion: v1\nproject:\n  name: frames\ntrustLevels: [internal]\nentities:\n  - name: Frame\n`;

const NODES = [ // members first; a zone's own position is ignored while it has members
  { id: "gateway", type: "network/api-gateway", displayName: "Gateway", position: { x: 80, y: 140 } },
  { id: "api", type: "compute/service", displayName: "Orders API", position: { x: 360, y: 140 } },
  { id: "stripe", type: "compute/service", displayName: "Card payments", position: { x: 80, y: 330 } },
  { id: "orders", type: "zone/namespace", displayName: "Orders", contains: ["api"], position: { x: 360, y: 140 } },
  { id: "cluster", type: "zone/cluster", displayName: "Cluster", trust: "internal", contains: ["gateway", "orders"], position: { x: 80, y: 140 } },
  { id: "payments", type: "zone/vendor", displayName: "Payments vendor", contains: ["stripe"], position: { x: 80, y: 330 } },
];

const FRAME_PADDING = 24;
const FRAME_LABEL_BAND = 36;

const rfNode = (page: Page, id: string) =>
  page.getByTestId("main-canvas").locator(`.react-flow__node[data-id="${id}"]`);

/**
 * The frame sits its padding outside its members' boxes, the label band above them. A nested
 * frame counts as a member box. Within 1 px: ReactFlow measures nodes in whole pixels.
 */
async function expectEncloses(page: Page, zoneId: string, memberIds: string[]) {
  await expect(async () => {
    const box = async (id: string) => {
      const b = await rfNode(page, id).boundingBox();
      if (!b) throw new Error(`${id} has no box`);
      return b;
    };
    const frame = await box(zoneId);
    const members = await Promise.all(memberIds.map(box));
    const expected = {
      left: Math.min(...members.map((m) => m.x)) - FRAME_PADDING,
      top: Math.min(...members.map((m) => m.y)) - FRAME_LABEL_BAND,
      right: Math.max(...members.map((m) => m.x + m.width)) + FRAME_PADDING,
      bottom: Math.max(...members.map((m) => m.y + m.height)) + FRAME_PADDING,
    };
    expect(Math.abs(frame.x - expected.left), `${zoneId} left`).toBeLessThanOrEqual(1);
    expect(Math.abs(frame.y - expected.top), `${zoneId} top`).toBeLessThanOrEqual(1);
    expect(Math.abs(frame.x + frame.width - expected.right), `${zoneId} right`).toBeLessThanOrEqual(1);
    expect(Math.abs(frame.y + frame.height - expected.bottom), `${zoneId} bottom`).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 5000 });
}

for (const mode of ["light", "dark"] as const) {
  test.describe(`Zone frames — visual regression (${mode})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((m) => {
        localStorage.setItem("archcanvas:theme", JSON.stringify({ palette: "rose-pine", mode: m, uiScale: 100 }));
      }, mode);
      await page.goto("/");
      await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
      await openMemoryProject(page, { ".archcanvas/main.yaml": NO_NODES }, "frames");
      await page.evaluate((nodes) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const graphStore = (window as any).__archcanvas_graphStore__;
        for (const n of nodes) graphStore.getState().addNode("__root__", n);
      }, NODES);
      await page.mouse.move(1, 1);
      const zoom = await page
        .getByTestId("main-canvas")
        .locator(".react-flow__viewport")
        .evaluate((viewport) => new DOMMatrix(getComputedStyle(viewport).transform).a);
      expect(zoom).toBe(1);
    });

    test(`nested frames: a heavy trust boundary around a thin zone (${mode})`, async ({ page }) => {
      await expectEncloses(page, "orders", ["api"]);
      await expectEncloses(page, "cluster", ["gateway", "orders"]);
      await expect(rfNode(page, "cluster").locator(".zone-frame")).toHaveClass(/\bzone-frame-trust\b/);
      await expect(rfNode(page, "orders").locator(".zone-frame")).toHaveClass(/\bzone-frame-group\b/);
      await expect(rfNode(page, "cluster").locator(".zone-frame-tag")).toHaveText("trust: internal");
      await expect(rfNode(page, "orders").locator(".zone-frame-tag")).toHaveCount(0);
      // The suite's 1% allowance is 250–1,000 px here: enough to hide a trust tag or a thin line.
      await expect(rfNode(page, "cluster")).toHaveScreenshot(`nested-frames-${mode}.png`, { maxDiffPixels: 10 });
    });

    test(`vendor frame: a thin line, the cloud mark and no tag (${mode})`, async ({ page }) => {
      await expectEncloses(page, "payments", ["stripe"]);
      await expect(rfNode(page, "payments").locator(".zone-frame")).toHaveClass(/\bzone-frame-group\b/);
      await expect(rfNode(page, "payments").locator(".zone-frame-label svg.lucide-cloud-cog")).toHaveCount(1);
      await expect(rfNode(page, "payments").locator(".zone-frame-tag")).toHaveCount(0);
      await expect(rfNode(page, "payments")).toHaveScreenshot(`vendor-frame-${mode}.png`, { maxDiffPixels: 10 });
    });
  });
}
