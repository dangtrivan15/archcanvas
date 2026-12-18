import { expect } from "@playwright/test";
import { test } from "./helpers/offlineRegistry";
import { gotoApp, resetToEmptyProject, createSubsystem, diveIntoSubsystem, getBreadcrumbText } from "./e2e-helpers";

// ---------------------------------------------------------------------------
// Fix 4: Empty project bootstrap — canvas is immediately usable
// ---------------------------------------------------------------------------

test.describe("project bootstrap", () => {
  test("app starts with a loaded project (not idle)", async ({ page }) => {
    await gotoApp(page);

    // Status bar should show scope info, not "No project open"
    // Scope to the status bar (bottom bar) to avoid matching breadcrumb "Root"
    const statusBar = page.locator("div.h-6.border-t");
    await expect(statusBar.getByText("Root")).toBeVisible();
    await expect(statusBar.getByTestId('node-count')).toBeVisible();
  });

  test("add node via command palette creates a node on canvas", async ({
    page,
  }) => {
    await gotoApp(page);

    // Start with 0 nodes
    const initialCount = await page.locator(".react-flow__node").count();
    expect(initialCount).toBe(0);

    // Open palette and select Service
    await page.keyboard.press("Meta+k");
    await page
      .getByRole("option", { name: /Service compute\/service/ })
      .click();

    // Node should appear
    await expect(page.locator(".react-flow__node")).toHaveCount(1);

    // Status bar should reflect the new node
    await expect(page.getByTestId('node-count')).toHaveAttribute('data-count', '1');
  });

  test("add multiple nodes via command palette", async ({ page }) => {
    await gotoApp(page);

    const nodeTypes = [
      /Service compute\/service/,
      /Database data\/database/,
      /Message Queue messaging\/message-queue/,
    ];

    for (const pattern of nodeTypes) {
      await page.keyboard.press("Meta+k");
      await page.getByRole("option", { name: pattern }).click();
      // Brief wait for state to settle
      await page.waitForTimeout(200);
    }

    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await expect(page.getByTestId('node-count')).toHaveAttribute('data-count', '3');
  });

  test("Reset resets the canvas", async ({ page }) => {
    await gotoApp(page);

    // Add a node first
    await page.keyboard.press("Meta+k");
    await page
      .getByRole("option", { name: /Service compute\/service/ })
      .click();
    await expect(page.locator(".react-flow__node")).toHaveCount(1);

    // Reset via store (File > Open… now opens a native dialog
    // which can't be automated in Playwright)
    await resetToEmptyProject(page);

    // Canvas should be empty again
    await expect(page.locator(".react-flow__node")).toHaveCount(0);
    await expect(page.getByTestId('node-count')).toHaveAttribute('data-count', '0');
  });

  test("Delete or Backspace in a property dropdown never deletes the node", async ({ page }) => {
    await gotoApp(page);
    await page.keyboard.press("Meta+k");
    await page.getByRole("option", { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);
    await page.locator(".react-flow__node").first().click();

    // Pick a language the way the user does: click the dropdown, choose an option.
    const language = page.locator("select").first();
    await language.click();
    await language.selectOption("Go");
    for (const key of ["Delete", "Backspace"]) {
      await expect(language).toBeFocused();
      await page.keyboard.press(key);
      await page.waitForTimeout(200);
      await expect(page.locator(".react-flow__node")).toHaveCount(1);
      await expect(page.getByTestId("node-count")).toHaveAttribute("data-count", "1");
    }
  });

  test("V and H switch the tool mode from the keyboard", async ({ page }) => {
    await gotoApp(page);
    await page.locator(".react-flow__pane").click();
    await page.keyboard.press("h");
    await expect(page.getByRole("button", { name: "Pan (H)" })).toHaveAttribute("data-active", "true");
    await page.keyboard.press("v");
    await expect(page.getByRole("button", { name: "Select (V)" })).toHaveAttribute("data-active", "true");
  });

  test("⌘⌫ or Ctrl+⌫ in a property dropdown never deletes the node, and ⌘Esc keeps it selected", async ({ page }) => {
    await gotoApp(page);
    await page.keyboard.press("Meta+k");
    await page.getByRole("option", { name: /Service compute\/service/ }).click();
    await page.waitForTimeout(200);
    await page.locator(".react-flow__node").first().click();

    const language = page.locator("select").first();
    await language.click();
    await language.selectOption("Go");
    for (const key of ["Meta+Backspace", "Control+Backspace", "Meta+Delete", "Meta+Escape"]) {
      await expect(language, key).toBeFocused();
      await page.keyboard.press(key);
      await page.waitForTimeout(200);
      await expect(page.locator(".react-flow__node"), key).toHaveCount(1);
      await expect(language, key).toBeVisible(); // the node is still selected, so its panel stays open
    }
  });

  test("keys pressed in a property checkbox or an open menu never drive the canvas", async ({ page }) => {
    await gotoApp(page);
    await page.keyboard.press("Meta+k");
    await page.getByRole("option", { name: /Object Storage/ }).click();
    await page.waitForTimeout(200);
    const nodes = page.locator(".react-flow__node");
    const selectTool = page.getByRole("button", { name: "Select (V)" });

    // A boolean property is a checkbox drawn as a button, not a native form control.
    await nodes.first().click();
    const checkbox = page.locator('[data-slot="checkbox"]').first();
    await checkbox.click();
    await expect(checkbox).toBeFocused();
    await page.keyboard.press("h");
    await page.keyboard.press("Delete");
    await page.waitForTimeout(200);
    await expect(selectTool).toHaveAttribute("data-active", "true");
    await expect(nodes).toHaveCount(1);

    // Keys typed while a menubar menu is open belong to the menu.
    await nodes.first().click();
    await page.getByRole("menubar").getByText("Registry").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("h");
    await page.keyboard.press("Delete");
    await page.waitForTimeout(200);
    await expect(selectTool).toHaveAttribute("data-active", "true");
    await expect(nodes).toHaveCount(1);

    // Once the menu closes, focus stays on its menubar trigger, and the canvas keys work again.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("h");
    await expect(page.getByRole("button", { name: "Pan (H)" })).toHaveAttribute("data-active", "true");
  });

  test("Escape that closes a menu inside a subsystem stays in the subsystem", async ({ page }) => {
    await gotoApp(page);
    await createSubsystem(page, "Order Service", /Service compute\/service/);
    await diveIntoSubsystem(page, "Order Service");
    // Nothing selected, so an Escape that reached the canvas would go up a level.
    await page.locator('[data-testid="main-canvas"] .react-flow__pane').click({ position: { x: 300, y: 300 } });
    await page.waitForTimeout(700);

    await page.getByRole("menubar").getByText("View").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(900);
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(await getBreadcrumbText(page)).toContain("Order Service");
  });
});

// ---------------------------------------------------------------------------
// Fix 5: Context menu wiring — Add Node + Auto Layout
// ---------------------------------------------------------------------------

test.describe("context menu actions", () => {
  test("Add Node opens the command palette", async ({ page }) => {
    await gotoApp(page);

    // Right-click canvas
    const canvas = page.locator(".react-flow");
    await canvas.click({ button: "right", position: { x: 400, y: 300 } });

    // Click Add Node...
    await page.getByRole("button", { name: "Add Node..." }).click();

    // Command palette should open — check the visible inner container
    // (cmdk dialog element is a positioning wrapper that Playwright may not
    // consider "visible")
    const paletteInput = page.locator("[cmdk-input]");
    await expect(paletteInput).toBeVisible();
  });

  test("Add Node → select type creates a node", async ({ page }) => {
    await gotoApp(page);

    // Right-click → Add Node → select Database
    const canvas = page.locator(".react-flow");
    await canvas.click({ button: "right", position: { x: 400, y: 300 } });
    await page.getByRole("button", { name: "Add Node..." }).click();
    await page
      .getByRole("option", { name: /Database data\/database/ })
      .click();

    await expect(page.locator(".react-flow__node")).toHaveCount(1);
  });

  test("Fit View resets the viewport", async ({ page }) => {
    await gotoApp(page);

    const canvas = page.locator(".react-flow");
    await canvas.click({ button: "right", position: { x: 400, y: 300 } });

    // Scope to the context menu to avoid matching ReactFlow's Fit View control
    const contextMenu = page.locator(".fixed.z-50.bg-popover");
    await contextMenu.getByRole("button", { name: "Fit View" }).click();

    // Context menu should close
    await expect(contextMenu).not.toBeVisible();
  });

  test("Auto Layout dispatches event without error", async ({ page }) => {
    await gotoApp(page);

    // Add a node so auto-layout has something to work with
    await page.keyboard.press("Meta+k");
    await page
      .getByRole("option", { name: /Service compute\/service/ })
      .click();
    await page.waitForTimeout(200);

    // Right-click an empty area of the canvas (away from the node at 0,0)
    const canvas = page.locator(".react-flow");
    await canvas.click({ button: "right", position: { x: 200, y: 600 } });

    // Use the context menu's specific selector (bg-popover distinguishes from other fixed elements)
    const contextMenu = page.locator(".fixed.z-50.bg-popover");
    await contextMenu.getByRole("button", { name: "Auto Layout" }).click();

    // Context menu should close, no crash
    await expect(contextMenu).not.toBeVisible();

    // Node should still exist
    await expect(page.locator(".react-flow__node")).toHaveCount(1);
  });
});

// ---------------------------------------------------------------------------
// Fix 10: Nodes placed at staggered positions (not all at 0,0)
// ---------------------------------------------------------------------------

test.describe("node positioning", () => {
  test("multiple nodes are placed at different positions", async ({ page }) => {
    await gotoApp(page);

    // Add two nodes
    await page.keyboard.press("Meta+k");
    await page
      .getByRole("option", { name: /Service compute\/service/ })
      .click();
    await page.waitForTimeout(200);

    await page.keyboard.press("Meta+k");
    await page
      .getByRole("option", { name: /Database data\/database/ })
      .click();
    await page.waitForTimeout(200);

    // Both nodes should exist
    const nodes = page.locator(".react-flow__node");
    await expect(nodes).toHaveCount(2);

    // Get positions via transform attribute
    const positions = await nodes.evaluateAll((els) =>
      els.map((el) => {
        const style = (el as HTMLElement).style;
        // ReactFlow uses transform: translate(Xpx, Ypx) for positioning
        const match = style.transform?.match(
          /translate\((-?\d+\.?\d*)px,\s*(-?\d+\.?\d*)px\)/,
        );
        return match ? { x: parseFloat(match[1]), y: parseFloat(match[2]) } : null;
      }),
    );

    // Both should have positions, and they should differ
    expect(positions[0]).not.toBeNull();
    expect(positions[1]).not.toBeNull();
    if (positions[0] && positions[1]) {
      const samePosition =
        positions[0].x === positions[1].x && positions[0].y === positions[1].y;
      expect(samePosition).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Batch undo — deleting multiple nodes undoes in a single Cmd+Z
// ---------------------------------------------------------------------------

test.describe("batch undo", () => {
  test("select-all + delete undoes with a single Cmd+Z", async ({ page }) => {
    await gotoApp(page);

    // Add 3 nodes
    const nodeTypes = [
      /Service compute\/service/,
      /Database data\/database/,
      /Message Queue messaging\/message-queue/,
    ];
    for (const pattern of nodeTypes) {
      await page.keyboard.press("Meta+k");
      await page.getByRole("option", { name: pattern }).click();
      await page.waitForTimeout(200);
    }
    await expect(page.locator(".react-flow__node")).toHaveCount(3);

    // Select all (Cmd+A) and delete
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Delete");
    await expect(page.locator(".react-flow__node")).toHaveCount(0);
    await expect(page.getByTestId('node-count')).toHaveAttribute('data-count', '0');

    // Single undo should restore all 3 nodes
    await page.keyboard.press("Meta+z");
    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await expect(page.getByTestId('node-count')).toHaveAttribute('data-count', '3');
  });

  test("redo after batch undo re-deletes all nodes", async ({ page }) => {
    await gotoApp(page);

    // Add 2 nodes
    await page.keyboard.press("Meta+k");
    await page
      .getByRole("option", { name: /Service compute\/service/ })
      .click();
    await page.waitForTimeout(200);
    await page.keyboard.press("Meta+k");
    await page
      .getByRole("option", { name: /Database data\/database/ })
      .click();
    await page.waitForTimeout(200);
    await expect(page.locator(".react-flow__node")).toHaveCount(2);

    // Select all, delete, undo, redo
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Delete");
    await expect(page.locator(".react-flow__node")).toHaveCount(0);

    await page.keyboard.press("Meta+z");
    await expect(page.locator(".react-flow__node")).toHaveCount(2);

    await page.keyboard.press("Meta+Shift+z");
    await expect(page.locator(".react-flow__node")).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// Panel toggles (View menu)
// ---------------------------------------------------------------------------

test.describe("panel toggles", () => {
  test("Toggle Left Panel collapses and expands", async ({ page }) => {
    await gotoApp(page);

    const leftPanel = page.locator('[data-slot="resizable-panel"]').first();

    // Get initial width
    const initialWidth = await leftPanel.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    expect(initialWidth).toBeGreaterThan(0);

    // Toggle to collapse
    await page.getByRole("menuitem", { name: "View" }).click();
    await page.getByRole("menuitem", { name: "Toggle Left Panel" }).click();
    await page.waitForTimeout(300);

    const collapsedWidth = await leftPanel.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    expect(collapsedWidth).toBe(0);

    // Toggle to expand
    await page.getByRole("menuitem", { name: "View" }).click();
    await page.getByRole("menuitem", { name: "Toggle Left Panel" }).click();
    await page.waitForTimeout(300);

    const expandedWidth = await leftPanel.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    expect(expandedWidth).toBeGreaterThan(0);
  });

  test("Toggle Right Panel collapses and expands", async ({ page }) => {
    await gotoApp(page);

    const rightPanel = page.locator('[data-slot="resizable-panel"]').last();

    const initialWidth = await rightPanel.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    expect(initialWidth).toBeGreaterThan(0);

    // Toggle to collapse
    await page.getByRole("menuitem", { name: "View" }).click();
    await page.getByRole("menuitem", { name: "Toggle Right Panel" }).click();
    await page.waitForTimeout(300);

    const collapsedWidth = await rightPanel.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    // Collapsed panel now shows a 28px expand strip (not fully hidden)
    expect(collapsedWidth).toBeLessThanOrEqual(28);

    // Toggle to expand
    await page.getByRole("menuitem", { name: "View" }).click();
    await page.getByRole("menuitem", { name: "Toggle Right Panel" }).click();
    await page.waitForTimeout(300);

    const expandedWidth = await rightPanel.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    expect(expandedWidth).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Auto-layout quality — ELK spacing, flow direction, edge label wrapping
// ---------------------------------------------------------------------------

test.describe("auto-layout quality", () => {
  /**
   * Helper: add 3 nodes and 2 edges (A→B→C) via store, then trigger auto-layout.
   */
  async function setupGraphAndLayout(page: import("@playwright/test").Page) {
    await gotoApp(page);

    // Add 3 nodes via command palette
    const nodeTypes = [
      /Service compute\/service/,
      /Database data\/database/,
      /Message Queue messaging\/message-queue/,
    ];
    for (const pattern of nodeTypes) {
      await page.keyboard.press("Meta+k");
      await page.getByRole("option", { name: pattern }).click();
      await page.waitForTimeout(200);
    }
    await expect(page.locator(".react-flow__node")).toHaveCount(3);

    // Add edges A→B and B→C via graphStore
    await page.evaluate(() => {
      const fileStore = (window as any).__archcanvas_fileStore__;
      const graphStore = (window as any).__archcanvas_graphStore__;
      const root = fileStore.getState().getCanvas("__root__");
      const nodes = root.data.nodes;
      if (nodes.length >= 3) {
        graphStore.getState().addEdge("__root__", {
          from: { node: nodes[0].id },
          to: { node: nodes[1].id },
          label: "REST API (JWT Bearer auth)",
        });
        graphStore.getState().addEdge("__root__", {
          from: { node: nodes[1].id },
          to: { node: nodes[2].id },
          label: "JPA/Flyway — segments, workspace_connections for tracking",
        });
      }
    });
    await page.waitForTimeout(200);

    // Trigger auto-layout via keyboard shortcut (Cmd+Shift+L)
    await page.keyboard.press("Meta+Shift+l");
    await page.waitForTimeout(800); // Wait for ELK layout + fitView animation
  }

  test("auto-layout spaces nodes apart (no overlap)", async ({ page }) => {
    await setupGraphAndLayout(page);

    // Get bounding boxes of all nodes
    const boxes = await page.locator(".react-flow__node").evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
      }),
    );

    expect(boxes.length).toBe(3);

    // Verify no pair of nodes overlaps
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const overlapsX = a.x < b.x + b.w && a.x + a.w > b.x;
        const overlapsY = a.y < b.y + b.h && a.y + a.h > b.y;
        expect(
          overlapsX && overlapsY,
          `node ${i} and node ${j} overlap`,
        ).toBe(false);
      }
    }
  });

  test("auto-layout places connected nodes in distinct layers", async ({ page }) => {
    await setupGraphAndLayout(page);

    // Get x-positions of all 3 nodes
    const xPositions = await page.locator(".react-flow__node").evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().x),
    );

    expect(xPositions.length).toBe(3);

    // With edges A→B→C, ELK's layered algorithm should assign each node
    // to a distinct layer — their x positions should all differ significantly
    const sorted = [...xPositions].sort((a, b) => a - b);
    const gap1 = sorted[1] - sorted[0];
    const gap2 = sorted[2] - sorted[1];

    // Each gap should be at least 50px (nodes are in separate layers, not stacked)
    expect(gap1).toBeGreaterThan(50);
    expect(gap2).toBeGreaterThan(50);
  });

  test("edge labels wrap instead of being forced to one line", async ({ page }) => {
    await setupGraphAndLayout(page);

    // Find an edge label with a long text
    const edgeLabel = page.locator(".edge-label").first();
    await expect(edgeLabel).toBeVisible();

    // Verify CSS allows wrapping
    const whiteSpace = await edgeLabel.evaluate(
      (el) => getComputedStyle(el).whiteSpace,
    );
    expect(whiteSpace).toBe("normal");

    const maxWidth = await edgeLabel.evaluate(
      (el) => getComputedStyle(el).maxWidth,
    );
    expect(maxWidth).toBe("180px");
  });
});
