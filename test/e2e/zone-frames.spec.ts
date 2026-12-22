import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject, memoryFiles } from './helpers/memoryProject';
import { screenMatrix } from './helpers/svgScreen';
import { drag as dragFrom, zoneDialog } from './helpers/zoneProject';

const MAIN = 'archcanvas/main.yaml';

// Every zone is positionless: the shape agents write.
const fixture = (stray = '{ x: 0, y: 520 }') => `apiVersion: archcanvas/v1
project: { name: Frames }
trustLevels: [public, internal]
nodes:
  - { id: dmz, type: zone/network, displayName: DMZ, trust: public, contains: [gateway] }
  - { id: cluster, type: zone/cluster, displayName: Cluster, trust: internal, contains: [apps, db] }
  - { id: apps, type: zone/namespace, displayName: Apps, contains: [api, worker] }
  - { id: payments, type: zone/vendor, displayName: Payments, contains: [card-api] }
  - { id: gateway, type: compute/service, position: { x: 0, y: 60 } }
  - { id: api, type: compute/service, args: { language: Go }, position: { x: 360, y: 60 } }
  - { id: worker, type: compute/service, position: { x: 360, y: 260 } }
  - { id: db, type: data/database, position: { x: 800, y: 160 } }
  - { id: card-api, type: compute/service, position: { x: 1100, y: 60 } }
  - { id: neighbor, type: compute/service, position: { x: 1400, y: 60 } }
  - { id: stray, type: compute/service, position: ${stray} }
edges:
  - { from: { node: gateway }, to: { node: api } }
  - { from: { node: api }, to: { node: db } }
  - { from: { node: api }, to: { node: card-api } }
`;
const FIXTURE = fixture();
const FRAMES = ['dmz', 'cluster', 'apps', 'payments'];

type Box = { x: number; y: number; width: number; height: number };

const rf = (page: Page, id: string) => page.getByTestId('main-canvas').locator(`.react-flow__node[data-id="${id}"]`);

/** A node's box in flow units: the wrapper's translate and its own size. */
const flowBox = (page: Page, id: string): Promise<Box> =>
  rf(page, id).evaluate((el) => {
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const h = el as HTMLElement;
    return { x: m.e, y: m.f, width: h.offsetWidth, height: h.offsetHeight };
  });

const screenBox = async (page: Page, id: string): Promise<Box> => (await rf(page, id).boundingBox())!;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** `box` sits inside `frame`'s padding: 24 at the sides and bottom, the 36 label band on top. */
const expectInside = (frame: Box, box: Box, what = '') => {
  expect(box.x - frame.x, `${what} left margin`).toBeGreaterThanOrEqual(23.5);
  expect(frame.x + frame.width - (box.x + box.width), `${what} right margin`).toBeGreaterThanOrEqual(23.5);
  expect(frame.y + frame.height - (box.y + box.height), `${what} bottom margin`).toBeGreaterThanOrEqual(23.5);
  expect(box.y - frame.y, `${what} top margin`).toBeGreaterThanOrEqual(35.5);
};

const stored = (page: Page, id: string) =>
  page.evaluate(
    (nid) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((window as any).__archcanvas_fileStore__.getState().getCanvas('__root__').data.nodes as any[])
        .find((n) => n.id === nid)?.position as { x: number; y: number } | undefined,
    id,
  );

const dirtyCount = (page: Page) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).__archcanvas_fileStore__.getState().dirtyCanvases.size as number,
  );

const zoom = (page: Page) =>
  page.locator('.react-flow__viewport').first().evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);

/** Screen boxes of `ids` stay the same across two polls: the fit after opening has finished. */
const settled = async (page: Page, ids: string[]) => {
  let prev = '';
  await expect
    .poll(async () => {
      const cur = JSON.stringify(await Promise.all(ids.map((id) => rf(page, id).boundingBox())));
      const same = cur === prev && !cur.includes('null');
      prev = cur;
      return same;
    }, { intervals: [250], timeout: 10_000 })
    .toBe(true);
};

async function openFrames(page: Page, main = FIXTURE, waitFor = ['cluster', 'payments']) {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { [MAIN]: main }, 'frames');
  await settled(page, waitFor);
}

const drag = async (page: Page, id: string, dx: number, dy: number) => {
  await settled(page, [id]);
  const box = await screenBox(page, id);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 });
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
};

/** What is on top at a screen point: `edge:<id>`, a node id, or null. */
const topAt = (page: Page, p: { x: number; y: number }) =>
  page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const edge = el?.closest('.react-flow__edge');
    if (edge) return `edge:${edge.getAttribute('data-id')}`;
    return el?.closest('.react-flow__node')?.getAttribute('data-id') ?? null;
  }, p);

/**
 * Points along an edge's drawn path, every 6px, that lie at least 4px inside a frame's screen box
 * and at least 4px from every node that is not a frame.
 */
const edgePointsIn = async (page: Page, edgeId: string, frameId: string) =>
  page.evaluate(([eid, fid, screenMatrixOf]) => {
    const canvas = document.querySelector('[data-testid="main-canvas"]')!;
    const group = [...canvas.querySelectorAll('.react-flow__edge')].find((g) => g.getAttribute('data-id') === eid);
    const path = group?.querySelector('path.edge-interaction-zone') as SVGPathElement | null;
    if (!path) throw new Error(`no edge ${eid}`);
    const frame = canvas.querySelector(`.react-flow__node[data-id="${fid}"]`)!.getBoundingClientRect();
    const others = [...canvas.querySelectorAll('.react-flow__node:not(.react-flow__node-archZoneFrame)')].map((n) =>
      n.getBoundingClientRect(),
    );
    const m = screenMatrixOf(path);
    const out: { x: number; y: number }[] = [];
    const total = path.getTotalLength();
    for (let at = 0; at <= total; at += 6) {
      const p = path.getPointAtLength(at);
      const x = p.x * m.a + p.y * m.c + m.e;
      const y = p.x * m.b + p.y * m.d + m.f;
      const inFrame = x >= frame.left + 4 && x <= frame.right - 4 && y >= frame.top + 4 && y <= frame.bottom - 4;
      const nearNode = others.some((r) => x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4);
      if (inFrame && !nearNode) out.push({ x, y });
    }
    return out;
  }, [edgeId, frameId, await screenMatrix(page)] as const);

const centre = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

test.describe('zones drawn as frames', () => {
  test('opens with frames around their members, a heavy line only on trust zones, in view and clean', { tag: '@view' }, async ({ page }) => {
    await openFrames(page);
    const MEMBERS: Record<string, string[]> = {
      dmz: ['gateway'],
      apps: ['api', 'worker'],
      cluster: ['apps', 'db'],
      payments: ['card-api'],
    };
    const boxes: Record<string, Box> = {};
    for (const id of [...FRAMES, 'gateway', 'api', 'worker', 'db', 'card-api', 'neighbor', 'stray']) {
      boxes[id] = await flowBox(page, id);
    }
    for (const [frame, members] of Object.entries(MEMBERS)) {
      for (const m of members) expectInside(boxes[frame], boxes[m], `${m} in ${frame}`);
    }
    const framesOver = (id: string) => FRAMES.filter((f) => overlaps(boxes[f], boxes[id]));
    expect(framesOver('stray')).toEqual([]);
    expect(framesOver('neighbor')).toEqual([]);
    expect(framesOver('gateway')).toEqual(['dmz']);
    expect(framesOver('card-api')).toEqual(['payments']);

    for (const id of ['dmz', 'cluster']) await expect(rf(page, id).locator('.zone-frame')).toHaveClass(/zone-frame-trust/);
    for (const id of ['apps', 'payments']) await expect(rf(page, id).locator('.zone-frame')).toHaveClass(/zone-frame-group/);
    const border = (id: string) =>
      rf(page, id).locator('.zone-frame').evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth));
    expect(await border('cluster')).toBeGreaterThanOrEqual(2);
    expect(await border('apps')).toBeLessThanOrEqual(1);

    // The fit on open framed the frames too, not only the nodes inside them.
    const view = (await page.getByTestId('main-canvas').locator('.react-flow').first().boundingBox())!;
    for (const id of FRAMES) {
      const b = await screenBox(page, id);
      expect(b.x, `${id} left`).toBeGreaterThanOrEqual(view.x);
      expect(b.y, `${id} top`).toBeGreaterThanOrEqual(view.y);
      expect(b.x + b.width, `${id} right`).toBeLessThanOrEqual(view.x + view.width);
      expect(b.y + b.height, `${id} bottom`).toBeLessThanOrEqual(view.y + view.height);
    }

    expect(await dirtyCount(page)).toBe(0);
    expect((await memoryFiles(page))[MAIN]).toBe(FIXTURE);
  });

  test('inside a frame, box selection, a pane click and a right-click work as on the empty canvas', async ({ page }) => {
    await openFrames(page);
    const pad = 12 * (await zoom(page)); // half the frame padding, on screen
    const api = await screenBox(page, 'api');
    const worker = await screenBox(page, 'worker');
    const right = Math.max(api.x + api.width, worker.x + worker.width);
    const bottom = worker.y + worker.height;

    // Starts on apps' padding: the frame body must let the press through to the pane.
    await page.mouse.move(right + pad, bottom + pad);
    await page.mouse.down();
    await page.mouse.move(api.x - pad, api.y - pad, { steps: 8 });
    await page.mouse.up();
    await expect(rf(page, 'api').locator('.arch-node')).toHaveClass(/\bselected\b/);
    await expect(rf(page, 'worker').locator('.arch-node')).toHaveClass(/\bselected\b/);
    await expect(rf(page, 'apps').locator('.zone-frame')).not.toHaveClass(/\bselected\b/);

    // apps' padding below worker, outside the selection rectangle: a click on the empty canvas.
    const spot = { x: worker.x + 10, y: bottom + pad };
    await page.mouse.click(spot.x, spot.y);
    await expect(page.getByTestId('main-canvas').locator('.arch-node.selected')).toHaveCount(0);

    await page.mouse.click(spot.x, spot.y, { button: 'right' });
    await expect(page.getByRole('button', { name: 'Add Node...' })).toBeVisible();
  });

  test('a selected frame stays beneath its edges and members', { tag: '@view' }, async ({ page }) => {
    // Below 1100px wide the selection's details cover the canvas's right side, where this reads the
    // canvas; an iPad held in landscape puts them beside it.
    if (page.viewportSize()!.width < 1100) await page.setViewportSize({ width: 1194, height: 834 });
    await openFrames(page);
    await rf(page, 'cluster').locator('.zone-frame-label').click();
    await expect(rf(page, 'cluster')).toHaveClass(/\bselected\b/);
    const z = await rf(page, 'cluster').evaluate((el) => Number((el as HTMLElement).style.zIndex));
    expect(z).toBeLessThan(0);

    const cluster = await flowBox(page, 'cluster');
    expectInside(cluster, await flowBox(page, 'api'), 'api');
    expectInside(cluster, await flowBox(page, 'db'), 'db');

    // Hit-testing follows paint order only if the frame takes pointer events everywhere.
    await page.addStyleTag({
      content: '.react-flow__node-archZoneFrame, .react-flow__node-archZoneFrame * { pointer-events: auto !important }',
    });
    const frame = await screenBox(page, 'cluster');
    expect(await topAt(page, { x: frame.x + frame.width / 2, y: frame.y + frame.height - 4 })).toBe('cluster');
    expect(await topAt(page, centre(await screenBox(page, 'api')))).toBe('api');
    const dbCentre = centre(await screenBox(page, 'db'));
    expect(await topAt(page, dbCentre)).toBe('db');

    const points = await edgePointsIn(page, 'api→db', 'cluster');
    expect(points.length).toBeGreaterThan(0);
    for (const p of points) expect(await topAt(page, p)).toMatch(/^edge:/);

    // Negative control: lifted above everything, the frame does take the hit.
    await rf(page, 'cluster').evaluate((el) => { (el as HTMLElement).style.zIndex = '5000'; });
    expect(await topAt(page, dbCentre)).toBe('cluster');
  });

  test('an external write that puts a non-member inside a frame shows it pushed out, stays clean, and the next move saves the push', async ({ page }) => {
    await openFrames(page);
    const written = fixture('{ x: 600, y: 120 }');
    await page.evaluate(
      ([p, c]) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ((window as any).__files__ as Map<string, string>).set(p, c);
      },
      [MAIN, written] as const,
    );
    await expect.poll(() => stored(page, 'stray'), { timeout: 6000 }).toEqual({ x: 600, y: 120 });
    await expect
      .poll(async () => overlaps(await flowBox(page, 'stray'), await flowBox(page, 'cluster')))
      .toBe(false);

    const shown = await flowBox(page, 'stray');
    expect({ x: shown.x, y: shown.y }).not.toEqual({ x: 600, y: 120 });
    for (const f of FRAMES) expect(overlaps(shown, await flowBox(page, f)), f).toBe(false);
    expect(await dirtyCount(page)).toBe(0);
    expect((await memoryFiles(page))[MAIN]).toBe(written);

    await drag(page, 'gateway', 30, 0);
    await expect.poll(() => stored(page, 'gateway').then((p) => p?.x)).toBeGreaterThan(0);
    const saved = (await stored(page, 'stray'))!;
    expect(Math.abs(saved.x - shown.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(saved.y - shown.y)).toBeLessThanOrEqual(1);

    await page.keyboard.press('Meta+z');
    await expect.poll(() => stored(page, 'stray')).toEqual({ x: 600, y: 120 });
    expect(await stored(page, 'gateway')).toEqual({ x: 0, y: 60 });
  });

  test('a member that grows after an edit grows its frame and pushes a covered non-member on screen only', async ({ page }) => {
    await openFrames(page);
    const before = await flowBox(page, 'payments');
    await page.evaluate(() =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__archcanvas_graphStore__.getState().updateNode('__root__', 'card-api', {
        displayName: 'Card payments API, renamed to a much longer display name than before',
      }),
    );
    await expect.poll(async () => (await flowBox(page, 'payments')).width).toBeGreaterThan(before.width + 150);
    const payments = await flowBox(page, 'payments');
    expect(payments.x + payments.width).toBeGreaterThan(1400); // it now covers the neighbour's stored spot

    // The shortest way out may be down or up, so the whole spot is compared.
    await expect
      .poll(async () => {
        const { x, y } = await flowBox(page, 'neighbor');
        return { x, y };
      })
      .not.toEqual({ x: 1400, y: 60 });
    const neighbor = await flowBox(page, 'neighbor');
    for (const f of FRAMES) expect(overlaps(neighbor, await flowBox(page, f)), f).toBe(false);
    expect(await stored(page, 'neighbor')).toEqual({ x: 1400, y: 60 });
  });

  test('frame and node sizes are the same in the close, medium and far zoom tiers', { tag: '@view' }, async ({ page }) => {
    await openFrames(page);
    const canvas = page.getByTestId('main-canvas');
    // The tier class is set directly: the tier is `zoomToTier(zoom)` (canvasStore), and the far
    // tier's 0.35 is below ReactFlow's default minZoom of 0.5, so zooming can't reach it.
    const setTier = async (tier: 'close' | 'medium' | 'far') => {
      await canvas.evaluate((el, t) => {
        el.classList.remove('zoom-tier-close', 'zoom-tier-medium', 'zoom-tier-far');
        el.classList.add(`zoom-tier-${t}`);
      }, tier);
      await page.waitForTimeout(300);
    };
    const sizes = async () => {
      const out: Record<string, Box> = {};
      for (const id of ['cluster', 'apps', 'api']) out[id] = await flowBox(page, id);
      return out;
    };

    await setTier('close');
    const close = await sizes();
    await expect(rf(page, 'api').locator('.arch-node-key-args')).toBeVisible();

    await setTier('medium');
    expect(await sizes()).toEqual(close);
    await expect(rf(page, 'api').locator('.arch-node-key-args')).toBeHidden();

    await setTier('far');
    expect(await sizes()).toEqual(close);
    await expect(rf(page, 'api').locator('.arch-node-type')).toBeHidden();
  });

  test('zones whose members are all positionless appear with their members, never empty or resizing', { tag: '@view' }, async ({ page }) => {
    const main = `apiVersion: archcanvas/v1
project: { name: Placed }
trustLevels: [internal]
nodes:
  - { id: cluster, type: zone/cluster, displayName: Cluster, trust: internal, contains: [apps, db] }
  - { id: apps, type: zone/namespace, displayName: Apps, contains: [api, worker] }
  - { id: api, type: compute/service }
  - { id: worker, type: compute/service }
  - { id: db, type: data/database }
edges:
  - { from: { node: api }, to: { node: db } }
`;
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    // Each frame is sampled twice: at rAF, and once it has rendered. A node object ReactFlow hasn't
    // seen (every node, when the registry rebuilds after opening) is hidden until its ResizeObserver
    // measures it, which happens in that frame's rendering step, before paint. Frames carry their
    // size and are never hidden that way, so at rAF they can show beside members about to reappear.
    // Members are therefore checked in the rendered samples: what is painted.
    await page.evaluate(() => {
      const DEEP: Record<string, string[]> = { cluster: ['apps', 'db', 'api', 'worker'], apps: ['api', 'worker'] };
      type Sample = { id: string; w: number; h: number; missing: string[]; rendered: boolean };
      const samples: Sample[] = [];
      (window as unknown as { __samples__: Sample[] }).__samples__ = samples;
      const snap = (rendered: boolean) => {
        const canvas = document.querySelector('[data-testid="main-canvas"]');
        for (const el of canvas?.querySelectorAll<HTMLElement>('.react-flow__node-archZoneFrame') ?? []) {
          if (getComputedStyle(el).visibility === 'hidden') continue;
          const id = el.getAttribute('data-id')!;
          const missing = (DEEP[id] ?? []).filter((m) => {
            const member = canvas!.querySelector<HTMLElement>(`.react-flow__node[data-id="${m}"]`);
            return !member || getComputedStyle(member).visibility === 'hidden';
          });
          samples.push({ id, w: el.offsetWidth, h: el.offsetHeight, missing, rendered });
        }
      };
      const until = performance.now() + 3000;
      const tick = () => {
        snap(false);
        // Posted from rAF, the message runs after this frame's rendering step.
        const channel = new MessageChannel();
        channel.port1.onmessage = () => snap(true);
        channel.port2.postMessage(null);
        if (performance.now() < until) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await openMemoryProject(page, { [MAIN]: main }, 'placed');
    await page.waitForTimeout(3200);

    const samples = await page.evaluate(
      () =>
        (window as unknown as { __samples__: { id: string; w: number; h: number; missing: string[]; rendered: boolean }[] })
          .__samples__,
    );
    const rendered = samples.filter((s) => s.rendered);
    expect(new Set(rendered.map((s) => s.id))).toEqual(new Set(['cluster', 'apps']));
    for (const s of rendered) expect(s.missing, `${s.id} drawn without members`).toEqual([]);
    for (const s of samples) expect([s.w, s.h], `${s.id} at the empty size`).not.toEqual([240, 140]);
    for (const id of ['cluster', 'apps']) {
      const shapes = new Set(samples.filter((s) => s.id === id).map((s) => `${s.w}x${s.h}`));
      expect([...shapes], `${id} sizes`).toHaveLength(1);
    }
  });
});

// An old leftover `default:` key is kept in the file but never read: `worker` is listed by no zone.
const LISTED = `apiVersion: archcanvas/v1
project: { name: Listed }
trustLevels: [op]
default: host
nodes:
  - { id: host, type: zone/host, displayName: Host, trust: op, contains: [api] }
  - { id: api, type: compute/service, position: { x: 0, y: 60 } }
  - { id: worker, type: compute/service, position: { x: 600, y: 60 } }
`;

test.describe('a zone holds only what it lists', () => {
  test('a zone that lists its nodes is drawn around them, with no Outside frames label', { tag: '@view' }, async ({ page }) => {
    await openFrames(page, LISTED, ['host', 'api', 'worker']);
    const host = await flowBox(page, 'host');
    expectInside(host, await flowBox(page, 'api'), 'api in host');
    expect(overlaps(host, await flowBox(page, 'worker')), 'worker outside the host frame').toBe(false);
    await expect(rf(page, 'host').locator('.zone-frame')).toHaveClass(/zone-frame-trust/);
    await expect(page.getByText('Outside frames')).toHaveCount(0);
  });

  test('the Move to zone dialog names No zone for a node no zone lists', async ({ page }) => {
    await openFrames(page, LISTED, ['host', 'api', 'worker']);
    const frame = await screenBox(page, 'host');
    await dragFrom(page, centre(await screenBox(page, 'worker')), { x: frame.x + frame.width - 12, y: frame.y + frame.height - 12 });
    await expect(zoneDialog(page).getByTestId('zone-dialog-row')).toHaveText(['worker: No zone → Host · trust: none → op']);
  });
});
