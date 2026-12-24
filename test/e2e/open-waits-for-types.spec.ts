import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { canvasCommand } from './helpers/canvasCommand';

// Opening a project from a real folder shows its own types from the first frame, and the opening
// fit frames the sizes those types give. The folder is the browser's private file system behind
// the app's own directory picker, as in first-open-framing.spec.ts, with every file read slowed:
// the in-memory test project answers reads at once, so the canvas could never be drawn before
// the types arrived.
//
// Every display name is longer than its type key, so the code font that loads after the first
// frame never changes a node's size here; first-open-framing.spec.ts covers that.

const TYPE_FILE = 'local-queue.yaml';
const QUEUE = `kind: NodeDef
apiVersion: v1
metadata:
  name: queue
  namespace: local
  version: 1.0.0
  displayName: Queue
  description: This project's own queue type.
  icon: MessageSquare
  shape: pipe
spec:
  ports:
    - { name: in, direction: inbound, protocol: [HTTP] }
    - { name: out, direction: outbound, protocol: [HTTP] }
`;

const mainYaml = (withZone: boolean) => `apiVersion: archcanvas/v1
project:
  name: own-types
nodes:
${withZone ? '  - { id: z, type: zone/network, displayName: Order Network, contains: [q, svc] }\n' : ''}  - { id: q, type: local/queue, displayName: Incoming Orders Queue, position: { x: 0, y: 0 } }
  - { id: svc, type: compute/service, displayName: Order Processing Service, position: { x: 300, y: 0 } }
  - { id: db, type: data/database, displayName: Primary Orders Database, position: { x: 300, y: 250 } }
  - { id: q2, type: local/queue, displayName: Shipment Events with a long name, position: { x: 0, y: 250 } }
edges:
  - { from: { node: svc, port: out }, to: { node: q, port: in } }
`;

const CANVAS = '[data-testid="main-canvas"]';
const queueNode = (page: Page) => page.locator(`${CANVAS} .react-flow__node[data-id="q"] .arch-node`);

interface Delays {
  /** Added to every file read. */
  readMs: number;
  /** Added to reads of the project's own NodeDef only. */
  typeReadMs?: number;
}

/** The picker hands back a real directory holding the project, whose file reads are slowed. */
async function servePickedFolder(page: Page, main: string, delays: Delays) {
  await page.addInitScript(
    ({ main, queue, typeFile, delays }) => {
      const read = FileSystemFileHandle.prototype.getFile;
      FileSystemFileHandle.prototype.getFile = async function () {
        const ms = delays.readMs + (this.name === typeFile ? (delays.typeReadMs ?? 0) : 0);
        if (ms > 0) await new Promise((r) => setTimeout(r, ms));
        return read.call(this);
      };
      const put = async (dir: FileSystemDirectoryHandle, name: string, text: string) => {
        const file = await dir.getFileHandle(name, { create: true });
        const w = await file.createWritable();
        await w.write(text);
        await w.close();
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).showDirectoryPicker = async () => {
        const opfs = await navigator.storage.getDirectory();
        const root = await opfs.getDirectoryHandle(`own-types-${Math.random().toString(36).slice(2)}`, { create: true });
        const dir = await root.getDirectoryHandle('archcanvas', { create: true });
        await put(dir, 'main.yaml', main);
        await put(await dir.getDirectoryHandle('nodedefs', { create: true }), typeFile, queue);
        return root;
      };
    },
    { main, queue: QUEUE, typeFile: TYPE_FILE, delays },
  );
}

interface Sample {
  phase: 'raf' | 'late';
  nodes: Record<string, { unknown: boolean; pipe: boolean }>;
}

/**
 * Samples the canvas's nodes on every frame: at requestAnimationFrame, and late in the frame from
 * a resize observer created after ReactFlow's (the closest stand-in for what is painted).
 */
async function recordFrames(page: Page) {
  await page.addInitScript((canvas) => {
    const samples: unknown[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__samples = samples;
    let probe: HTMLElement | null = null;
    let frame = 0;
    const sample = (phase: string) => {
      const layer = document.querySelector(`${canvas} .react-flow__nodes`);
      if (!layer) return;
      const nodes: Record<string, { unknown: boolean; pipe: boolean }> = {};
      for (const el of layer.children) {
        if (!el.classList.contains('react-flow__node')) continue;
        nodes[el.getAttribute('data-id') ?? ''] = {
          unknown: !!el.querySelector('.unknown-type'),
          pipe: !!el.querySelector('.node-shape-pipe'),
        };
      }
      if (Object.keys(nodes).length > 0) samples.push({ phase, nodes });
    };
    const loop = () => {
      frame++;
      if (!probe && document.querySelector(`${canvas} .react-flow__nodes`)) {
        probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
        document.body.appendChild(probe);
        new ResizeObserver(() => sample('late')).observe(probe);
      }
      if (probe) probe.style.width = `${(frame % 2) + 1}px`;
      sample('raf');
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }, CANVAS);
}

const viewportTransform = (page: Page) =>
  page.evaluate(
    (canvas) => document.querySelector<HTMLElement>(`${canvas} .react-flow__viewport`)?.style.transform ?? '',
    CANVAS,
  );

/** Waits until the transform holds still across reads spanning 600 ms, longer than the fit's 500 ms safety timer. */
async function settledTransform(page: Page): Promise<string> {
  const reads: string[] = [];
  await expect
    .poll(
      async () => {
        reads.push(await viewportTransform(page));
        const last = reads.slice(-7);
        return last.length === 7 && last[0] !== '' && last.every((t) => t === last[0]);
      },
      { intervals: [100], timeout: 15_000 },
    )
    .toBe(true);
  return reads.at(-1)!;
}

function parseTransform(transform: string) {
  const m = /translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)\s*scale\(([-\d.e]+)\)/.exec(transform);
  if (!m) throw new Error(`not a viewport transform: ${transform}`);
  return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
}

/** The settled viewport after Fit View, from the same place the toolbar and the command palette ask for it. */
async function fitViewTransform(page: Page): Promise<string> {
  await canvasCommand(page, { type: 'fit-view' });
  return settledTransform(page);
}

function expectSameFraming(actual: string, expected: string) {
  const a = parseTransform(actual);
  const e = parseTransform(expected);
  expect(Math.abs(a.x - e.x), `x: ${actual} vs ${expected}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.y - e.y), `y: ${actual} vs ${expected}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.zoom - e.zoom), `zoom: ${actual} vs ${expected}`).toBeLessThanOrEqual(0.002);
}

async function openFromGate(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /open…/i }).click();
}

const samplesOf = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__samples as Sample[]);

for (const withZone of [false, true]) {
  test(`the project's own types are drawn from the first frame, and the opening fit is final${withZone ? ' (zone)' : ''}`, async ({ page }) => {
    await servePickedFolder(page, mainYaml(withZone), { readMs: 25 });
    await recordFrames(page);
    await openFromGate(page);

    await expect(queueNode(page)).toHaveClass(/\bnode-shape-pipe\b/);
    const opened = await settledTransform(page);

    const samples = await samplesOf(page);
    expect(samples.length).toBeGreaterThan(0);
    const first = samples[0];
    expect(first.nodes.q, 'q on the first drawn frame').toEqual({ unknown: false, pipe: true });
    expect(first.nodes.q2, 'q2 on the first drawn frame').toEqual({ unknown: false, pipe: true });
    const unknown = samples.filter((s) => Object.values(s.nodes).some((n) => n.unknown));
    expect(unknown, 'frames that drew a node as "Unknown type"').toHaveLength(0);

    expectSameFraming(opened, await fitViewTransform(page));
  });
}

test.describe('types that take longer than the open waits', () => {
  // The open waits 2 s for the types; this NodeDef takes 5 s to read.
  const slowType: Delays = { readMs: 0, typeReadMs: 5_000 };

  test('the project opens without them, and is fitted again once they arrive', async ({ page }) => {
    test.setTimeout(30_000);
    await servePickedFolder(page, mainYaml(false), slowType);
    await openFromGate(page);

    await expect(queueNode(page)).toHaveClass(/\bunknown-type\b/);
    await settledTransform(page);

    await expect(queueNode(page)).toHaveClass(/\bnode-shape-pipe\b/, { timeout: 10_000 });
    const refitted = await settledTransform(page);
    expectSameFraming(refitted, await fitViewTransform(page));
  });

  test('a viewport the person has moved stays where they left it', async ({ page }) => {
    test.setTimeout(30_000);
    await servePickedFolder(page, mainYaml(false), slowType);
    await openFromGate(page);

    await expect(queueNode(page)).toHaveClass(/\bunknown-type\b/);
    await settledTransform(page);
    const pane = page.locator(`${CANVAS} .react-flow__pane`);
    const box = (await pane.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 120);
    const moved = await settledTransform(page);
    await expect(queueNode(page)).toHaveClass(/\bunknown-type\b/);

    await expect(queueNode(page)).toHaveClass(/\bnode-shape-pipe\b/, { timeout: 10_000 });
    expect(await settledTransform(page)).toBe(moved);
  });
});
