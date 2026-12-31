import type { Page } from '@playwright/test';

/**
 * Navigate to the app and bypass the ProjectGate by initializing
 * an empty in-memory project with a stub FileSystem.
 *
 * E2E tests can't interact with native file pickers, so this helper
 * sets up the Zustand store directly via page.evaluate. The store is
 * exposed on `window.__archcanvas_fileStore__` by fileStore.ts.
 */
export async function gotoApp(page: Page, path: string = '/'): Promise<void> {
  await page.goto(path);
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    if (!store) throw new Error('fileStore not exposed on window');

    // Create an empty project (same as the old app bootstrap behavior)
    store.getState().initializeEmptyProject();

    // Set a stub FileSystem so the gate check (fs !== null) passes.
    // E2E tests don't persist files — the stub is sufficient.
    store.setState({
      fs: {
        getName: () => 'test-project',
        getPath: () => null,
        readFile: async () => '',
        writeFile: async () => {},
        exists: async () => false,
        mkdir: async () => {},
        listFiles: async () => [],
      },
    });
  });

  // Wait for React to re-render past the gate
  await page.waitForTimeout(100);
}

/**
 * Wait until the canvas viewport stops moving. Opening a project frames it
 * with a short viewport tween, so pixel reads taken right away can land on
 * a moving canvas.
 *
 * Before that tween, the view holds still where it started while the canvas
 * waits for its nodes to be measured, up to half a second. Holding still then
 * is not settled: the canvas marks it with `data-fit-pending`, so this waits
 * for that mark to go first.
 *
 * A tween moves only when the browser draws a frame, and WebKit in CI has
 * drawn none for most of a second while timers and scripts still ran: the
 * tween held still part-way through, and a fit asked for in that time had not
 * started. So the view counts as still only when it is the same after 250 ms
 * and at least three frames. A fit asked for just before the check moves on
 * the second frame (ReactFlow starts it on one frame and its tween steps on
 * the next), and the third is margin for the order frame callbacks run in.
 */
export async function waitForViewportToSettle(page: Page): Promise<void> {
  await page.waitForFunction(() => !document.querySelector('[data-fit-pending]'), undefined, { timeout: 10_000 });
  const heldStill = () =>
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const transform = () => getComputedStyle(document.querySelector('.react-flow__viewport')!).transform;
          const before = transform();
          const start = performance.now();
          let frames = 0;
          const onFrame = () => {
            frames += 1;
            if (frames < 3 || performance.now() - start < 250) requestAnimationFrame(onFrame);
            else resolve(transform() === before);
          };
          requestAnimationFrame(onFrame);
        }),
    );
  for (let tries = 0; tries < 40; tries++) {
    if (await heldStill()) return;
  }
  throw new Error('canvas viewport kept moving');
}

/**
 * Reset to an empty project via the store (replaces the old
 * File > Open… menu click which now opens a native dialog).
 */
export async function resetToEmptyProject(page: Page): Promise<void> {
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    store.getState().initializeEmptyProject();
    // Clear dirty canvases and keep the stub fs
    store.setState({ dirtyCanvases: new Set() });
  });
  await page.waitForTimeout(100);
}

/**
 * Set up the app in needs_onboarding state (simulating opening an empty directory).
 * The wizard should appear instead of the canvas.
 */
/**
 * Create a subsystem via the context menu.
 * Opens context menu → picks "Create Subsystem..." → picks type → fills name dialog → creates.
 */
export async function createSubsystem(
  page: Page,
  name: string,
  typePattern: RegExp,
): Promise<void> {
  // Open palette in subsystem mode via context menu on canvas background
  const canvas = page.locator('.react-flow__pane');
  await canvas.click({ button: 'right', position: { x: 200, y: 200 } });
  await page.getByText('Create Subsystem...').click();

  // Pick the node type
  await page.getByRole('option', { name: typePattern }).click();

  // Fill the dialog
  await page.getByTestId('subsystem-name-input').fill(name);
  await page.getByTestId('subsystem-create-btn').click();

  // Wait for dialog to close and node to appear
  await page.waitForTimeout(200);
}

/**
 * Dive into a subsystem via context menu on a RefNode.
 */
export async function diveIntoSubsystem(
  page: Page,
  nodeText: string,
): Promise<void> {
  const node = page.locator('[data-testid="main-canvas"] .react-flow__node').filter({ hasText: nodeText });
  await node.click({ button: 'right' });
  await page.getByRole('button', { name: 'Dive In' }).click();
  // Wait for navigation animation
  await page.waitForTimeout(700);
}

/**
 * Get the current breadcrumb text.
 */
export async function getBreadcrumbText(page: Page): Promise<string> {
  const breadcrumb = page.locator('[data-testid="breadcrumb"]');
  return breadcrumb.innerText();
}

export async function gotoEmptyProject(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    if (!store) throw new Error('fileStore not exposed on window');

    store.setState({
      fs: {
        getName: () => 'test-project',
        getPath: () => null,
        readFile: async () => '',
        writeFile: async () => {},
        exists: async () => false,
        mkdir: async () => {},
        listFiles: async () => [],
      },
      status: 'needs_onboarding',
      project: null,
      error: null,
    });
  });
  await page.waitForTimeout(100);
}
