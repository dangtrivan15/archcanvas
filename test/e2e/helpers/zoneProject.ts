import { expect, type Page } from '@playwright/test';
import { waitForViewportToSettle } from '../e2e-helpers';
import { REV } from './githubRoute';
import { openMemoryProject, withMarker } from './memoryProject';

export const MAIN = 'archcanvas/main.yaml';

export interface Point { x: number; y: number }
export interface Box extends Point { width: number; height: number }

/** Two trust zones side by side, a nested group inside Internal, and a node in no zone. Zones are positionless. */
export const ZONES = `apiVersion: v1
project: { name: Zones }
trustLevels: [public, internal]
nodes:
  - { id: public, type: zone/network, displayName: Public, trust: public, contains: [web, web2] }
  - { id: internal, type: zone/network, displayName: Internal, trust: internal, contains: [api, team] }
  - { id: team, type: zone/cluster, displayName: Team, contains: [db] }
  - { id: web, type: compute/service, displayName: Web, position: { x: 0, y: 0 } }
  - { id: web2, type: compute/service, displayName: Web 2, position: { x: 0, y: 160 } }
  - { id: api, type: compute/service, displayName: API, position: { x: 600, y: 0 } }
  - { id: db, type: data/database, displayName: DB, position: { x: 600, y: 360 } }
  - { id: loose, type: compute/service, displayName: Loose, position: { x: 0, y: 600 } }
`;

/** The base of `LOCAL_ZONES`: one trust zone round one node. */
export const BASE_ZONES = `apiVersion: v1
project: { name: Base }
trustLevels: [public, internal]
nodes:
  - { id: core, type: zone/network, displayName: Core, trust: internal, contains: [api] }
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
`;

/** Extends `BASE_ZONES` with one node of its own, below Core. */
export const LOCAL_ZONES = `apiVersion: v1
extends: app
projects: { app: { git: https://github.com/fixtures/extends, rev: ${REV}, path: base } }
nodes:
  - { id: cache, type: compute/service, displayName: Cache, add: true, position: { x: 0, y: 400 } }
`;

export const node = (page: Page, id: string) =>
  page.getByTestId('main-canvas').locator(`.react-flow__node[data-id="${id}"]`);

/** A zone frame's label: its name, and the handle a frame is dragged by. */
export const label = (page: Page, zoneId: string) => node(page, zoneId).locator('.zone-frame-label');

/** A node's (or a frame's) box on screen. */
export const boxOf = async (page: Page, id: string): Promise<Box> => {
  const box = await node(page, id).boundingBox();
  if (!box) throw new Error(`${id} is not drawn`);
  return box;
};

export const centre = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/**
 * A mouse drag in steps that moves what is under `from` so that point ends at `to`. ReactFlow starts
 * a drag on the first move past its threshold and measures the drag from there, so a 2px first step
 * starts it and the rest of the path is shifted by that step. `halfway` runs halfway along, with the
 * button still down.
 */
export async function drag(page: Page, from: Point, to: Point, halfway?: () => Promise<void>): Promise<void> {
  const lead = 2;
  const end = { x: to.x + lead, y: to.y + lead };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + lead, from.y + lead);
  await page.mouse.move((from.x + end.x) / 2, (from.y + end.y) / 2, { steps: 5 });
  await halfway?.();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.mouse.up();
}

/** Internal's empty middle in `ZONES`: below API, above Team's frame. */
export async function internalGap(page: Page): Promise<Point> {
  const api = await boxOf(page, 'api');
  const team = await boxOf(page, 'team');
  return { x: centre(api).x, y: (api.y + api.height + team.y) / 2 };
}

/** A node's position in flow units, as ReactFlow draws it. */
export const translate = async (page: Page, id: string): Promise<Point> => {
  const t = await node(page, id).evaluate((el) => (el as HTMLElement).style.transform);
  const m = t.match(/translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/);
  if (!m) throw new Error(`no translate on ${id}: ${t}`);
  return { x: parseFloat(m[1]), y: parseFloat(m[2]) };
};

/** The root canvas's nodes as the project's own file holds them (an extending project's patch entries). */
export const rootNodes = (page: Page): Promise<Record<string, unknown>[]> =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).__archcanvas_fileStore__.getState().getCanvas('__root__').data.nodes,
  );

const field = async (page: Page, id: string, key: string) =>
  (await rootNodes(page)).find((n) => n.id === id)?.[key];

export const containsOf = (page: Page, zoneId: string) => field(page, zoneId, 'contains');
export const positionOf = (page: Page, id: string) => field(page, id, 'position');

export const dirtyCount = (page: Page): Promise<number> =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).__archcanvas_fileStore__.getState().dirtyCanvases.size as number,
  );

export const save = (page: Page) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).__archcanvas_fileStore__.getState().save(),
  );

export const readMain = (page: Page): Promise<string> =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate((p) => (window as any).__files__.get(p) as string, MAIN);

/**
 * Writes the project's main file the way an editor outside the app would; the app's watcher picks it up.
 * The file keeps the project's identity line, as the one it opened with has it.
 */
export const writeMain = (page: Page, content: string) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ([p, c]) => void (window as any).__files__.set(p, c),
    [MAIN, withMarker(content)] as const,
  );

export const zoneDialog = (page: Page) => page.getByRole('alertdialog', { name: 'Change zone membership?' });

/** Waits until the frames are drawn and the view has stopped moving, so a drag lands where it is aimed. */
async function settle(page: Page, frames: string[]) {
  for (const id of frames) await expect(label(page, id)).toBeVisible();
  await waitForViewportToSettle(page);
}

/** Opens `main` (by default `ZONES`) on an in-memory filesystem. */
export async function openZones(page: Page, main = ZONES): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { [MAIN]: main }, 'zones');
  await settle(page, ['public', 'internal', 'team']);
}

/**
 * Opens `local` (by default `LOCAL_ZONES`) on an in-memory filesystem (`window.__files__`), with `base`
 * (by default `BASE_ZONES`) injected as its base through the opener override, so no request reaches GitHub.
 * `localFiles` are more of the project's own files (project-relative paths), such as its NodeDefs.
 */
export async function openExtending(
  page: Page,
  local = LOCAL_ZONES,
  base = BASE_ZONES,
  localFiles: Record<string, string> = {},
): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await page.evaluate(
    async ([local, base, localFiles]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const makeFs = (name: string, files: Map<string, string>) => ({
        getName: () => name,
        getPath: () => null,
        readFile: async (p: string) => {
          if (!files.has(p)) throw new Error('ENOENT ' + p);
          return files.get(p)!;
        },
        readFileBytes: async (p: string) => new TextEncoder().encode(files.get(p) ?? ''),
        writeFile: async (p: string, c: string) => { files.set(p, c); },
        // A directory exists while a file is under it.
        exists: async (p: string) => files.has(p) || [...files.keys()].some((k) => k.startsWith(p + '/')),
        mkdir: async () => {},
        listFiles: async (dir: string) =>
          [...files.keys()].filter((k) => k.startsWith(dir + '/')).map((k) => k.slice(dir.length + 1)),
        listFilesRecursive: async () => [...files.keys()],
        listEntries: async (dir: string) =>
          [...files.keys()]
            .filter((k) => k.startsWith(dir + '/'))
            .map((k) => ({ name: k.slice(dir.length + 1), type: 'file' as const })),
        stat: async (p: string) => ({ type: 'file' as const, size: files.get(p)?.length ?? 0, mtimeMs: 0 }),
        deleteFile: async (p: string) => { files.delete(p); },
        getRootHandle: () => ({ name }),
      });
      const files = new Map<string, string>([...Object.entries(localFiles), ['archcanvas/main.yaml', local]]);
      w.__files__ = files;
      const baseFs = makeFs('base', new Map<string, string>([['archcanvas/main.yaml', base]]));
      w.__archcanvas_baseStore__.getState().setOpenerOverride(async () => baseFs);
      const asSource = (f: { getName(): string }) => ({ kind: 'memory', fs: f, capabilities: { write: true, watch: true }, name: f.getName() });
      await w.__archcanvas_fileStore__.getState().openProject(asSource(makeFs('local', files)));
    },
    [withMarker(local), base, localFiles] as const,
  );
  await expect(node(page, 'cache')).toBeVisible();
  await settle(page, ['core']);
}
