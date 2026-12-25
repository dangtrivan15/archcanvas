import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import { createContractController, type ContractController, type ControllerProps } from '@/embed/controller';
import { CONTRACT_VERSION, type ArchCanvasEvent, type ProjectFile } from '@/embed/contract';
import { MAX_FILES } from '@/storage/pins/github';
import { ensurePin } from '@/storage/pins/ensurePin';
import { parsePin } from '@/storage/pins/pin';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { edgeKeyOf } from '@/types/edgeKey';
import { fakeGitHub } from '../../helpers/fakeGitHub';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';
import { version } from '../../../package.json';

const y = (d: unknown) => stringify(d);
const M = 'archcanvas/main.yaml';
const O = 'archcanvas/orders.yaml';
const P = 'archcanvas/payments.yaml';
const T = 'archcanvas/nodedefs/widget.yaml';

const svc = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'compute/service', ...extra });
const edge = (from: string, to: string) => ({ from: { node: from }, to: { node: to } });
const main = (nodes: unknown[], edges: unknown[] = [], name = 'Shop') =>
  y({ apiVersion: 'archcanvas/v1', project: { name }, nodes, edges });
const canvasFile = (id: string, nodes: unknown[]) => y({ id, type: 'compute/service', nodes });

/** Three levels: the root, orders under it, payments under orders. */
const shop = (rootName = 'Shop'): Record<string, string> => ({
  [M]: main(
    [svc('web'), svc('db'), svc('cache'), { id: 'orders', ref: 'orders.yaml' }],
    [edge('web', 'db'), edge('web', 'cache')],
    rootName,
  ),
  [O]: canvasFile('orders', [svc('api'), { id: 'payments', ref: 'payments.yaml' }]),
  [P]: canvasFile('payments', [svc('stripe')]),
});

const widget = (displayName: string) => `
kind: NodeDef
apiVersion: v1
metadata:
  name: widget
  namespace: custom
  version: "1.0.0"
  displayName: ${displayName}
  description: A custom node
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;

/** Files as a host hands them. */
const handed = (record: Record<string, string>): ProjectFile[] =>
  Object.entries(record).map(([path, content]) => ({ path, content }));
const props = (files: readonly ProjectFile[], extra: Partial<ControllerProps> = {}): ControllerProps => ({
  contractVersion: CONTRACT_VERSION,
  files,
  mode: 'view',
  ...extra,
});

let session: Session;
let controller: ContractController;
let events: ArchCanvasEvent[];
/** The root text of each copy the session loaded, in order. */
let loadedRoots: string[];
/** When set, the next load waits for it before it runs. */
let hold: Promise<void> | null;

const file = () => session.file.getState();
const nav = () => session.navigation.getState();
const loadSpy = () => vi.mocked(file().loadProject);
const openSpy = () => vi.mocked(file().openProject);
const typesSpy = () => vi.mocked(session.types.getState().reloadProjectLocal);
const nodeIds = (canvasId: string) => file().getCanvas(canvasId)?.data.nodes?.map((n) => n.id);
const errors = () => events.filter((e) => e.type === 'error');

/** A load the test releases: the next load the session starts waits for `release`. */
function holdNextLoad(): { release: () => void } {
  let release!: () => void;
  hold = new Promise<void>((r) => (release = r));
  return { release };
}

/**
 * Waits until the controller has nothing left to do: every load it started has finished, the base has
 * settled, and what follows them has run. Loops while new loads keep starting.
 */
async function settle(): Promise<void> {
  const spies = [openSpy(), loadSpy(), typesSpy()];
  const count = () => spies.reduce((n, s) => n + s.mock.calls.length, 0);
  for (let seen = -1; seen !== count(); ) {
    seen = count();
    await Promise.allSettled(spies.flatMap((s) => s.mock.results.map((r) => r.value)));
    await vi.waitFor(() => expect(session.base.getState().status).not.toBe('loading'));
    await new Promise((r) => setTimeout(r, 0));
  }
}

beforeEach(() => {
  session = createTestSession();
  events = [];
  loadedRoots = [];
  hold = null;
  const real = file().loadProject;
  vi.spyOn(file(), 'loadProject').mockImplementation(async (fs, source) => {
    loadedRoots.push(await fs.readFile(M));
    const wait = hold;
    hold = null;
    if (wait) await wait;
    return real(fs, source);
  });
  vi.spyOn(file(), 'openProject');
  vi.spyOn(session.types.getState(), 'reloadProjectLocal');
  controller = createContractController(session, { onEvent: (e) => events.push(e) });
});

afterEach(() => {
  controller.dispose();
  vi.restoreAllMocks();
});

describe('refusals', () => {
  it('a contract version other than 1 is one fatal error, and nothing loads', async () => {
    await controller.open(props(handed(shop()), { contractVersion: 2 as never }));
    controller.setFiles(handed(shop('Other')));
    controller.update(props(handed(shop('Third'))));
    await controller.open(props(handed(shop())));
    await settle();
    expect(events).toEqual([{ type: 'error', code: 'contract-version', message: expect.any(String), fatal: true }]);
    expect(openSpy()).not.toHaveBeenCalled();
    expect(loadSpy()).not.toHaveBeenCalled();
    expect(file().status).toBe('idle');
  });

  it('edit mode gets a non-fatal mode-unsupported, and the project opens view-only', async () => {
    const files = handed(shop());
    await controller.open(props(files, { mode: 'edit' }));
    expect(events).toEqual([
      { type: 'error', code: 'mode-unsupported', message: expect.any(String), fatal: false },
      { type: 'ready', contractVersion: 1, version },
    ]);
    expect(file().status).toBe('loaded');
    expect(session.canEdit().ok).toBe(false);

    // Only a change to edit is refused again.
    controller.update(props(files, { mode: 'edit' }));
    controller.update(props(files, { mode: 'view' }));
    expect(errors()).toHaveLength(1);
    controller.update(props(files, { mode: 'edit' }));
    expect(errors()).toHaveLength(2);
    expect(errors()[1]).toMatchObject({ code: 'mode-unsupported', fatal: false });
    expect(session.canEdit().ok).toBe(false);
  });
});

describe('opening', () => {
  it('the first open sends ready once, with the package version, and the project is view-only', async () => {
    await controller.open(props(handed(shop())));
    expect(events).toEqual([{ type: 'ready', contractVersion: 1, version }]);
    expect(file().status).toBe('loaded');
    expect(session.canEdit().ok).toBe(false);
    expect(file().source!.capabilities).toMatchObject({ write: false, watch: false });
    expect(nodeIds(ROOT_CANVAS_KEY)).toEqual(['web', 'db', 'cache', 'orders']);

    controller.setFiles(handed(shop('Shop v2')));
    await settle();
    expect(file().project!.root.data.project?.name).toBe('Shop v2');
    expect(events).toHaveLength(1);
  });

  it('starts the session: validation runs on its own as the project opens', async () => {
    await controller.open(props(handed(shop())));
    await vi.waitFor(() => expect(session.validation.getState().report?.canvasId).toBe(ROOT_CANVAS_KEY), { timeout: 2000 });
  });

  it('the session stays the caller\'s: dispose stops only the controller', async () => {
    await controller.open(props(handed(shop())));
    controller.dispose();
    controller.dispose();
    expect(session.disposed).toBe(false);
  });
});

describe('comparing copies', () => {
  it('a new array with the same content sends nothing and does not reload', async () => {
    await controller.open(props(handed(shop())));
    openSpy().mockClear();
    loadSpy().mockClear();
    controller.setFiles([...handed(shop())].reverse());
    controller.update(props(handed(shop())));
    await settle();
    expect(openSpy()).not.toHaveBeenCalled();
    expect(loadSpy()).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
  });

  it('a host re-render with the unchanged prop does not revert a setFiles', async () => {
    const first = handed(shop());
    await controller.open(props(first));
    controller.setFiles(handed(shop('Set by the handle')));
    await settle();
    expect(file().project!.root.data.project?.name).toBe('Set by the handle');

    loadSpy().mockClear();
    controller.update(props(first));
    controller.update(props(handed(shop())));
    await settle();
    expect(loadSpy()).not.toHaveBeenCalled();
    expect(file().project!.root.data.project?.name).toBe('Set by the handle');

    // A prop that does change is a new copy.
    controller.update(props(handed(shop('From the prop'))));
    await settle();
    expect(file().project!.root.data.project?.name).toBe('From the prop');
  });
});

describe('reloads', () => {
  it('a new version reloads through the same files and keeps the level', async () => {
    await controller.open(props(handed(shop())));
    nav().diveIn('orders');
    nav().diveIn('payments');
    expect(nav().breadcrumb.map((b) => b.canvasId)).toEqual([ROOT_CANVAS_KEY, 'orders', 'payments']);
    const fs = file().fs;
    openSpy().mockClear();

    controller.setFiles(handed({ ...shop(), [P]: canvasFile('payments', [svc('stripe'), svc('ledger')]) }));
    await settle();
    expect(nodeIds('payments')).toEqual(['stripe', 'ledger']);
    expect(openSpy()).not.toHaveBeenCalled();
    expect(file().fs).toBe(fs);
    expect(nav().currentCanvasId).toBe('payments');
    expect(nav().breadcrumb.map((b) => b.canvasId)).toEqual([ROOT_CANVAS_KEY, 'orders', 'payments']);
    // The project's own types are kept when none of its type files changed.
    expect(typesSpy()).not.toHaveBeenCalled();
  });

  it('a removed canvas climbs to the deepest breadcrumb entry still shown', async () => {
    await controller.open(props(handed(shop())));
    nav().diveIn('orders');
    nav().diveIn('payments');
    const { [P]: _gone, ...rest } = shop();
    controller.setFiles(handed({ ...rest, [O]: canvasFile('orders', [svc('api')]) }));
    await settle();
    expect(nav().currentCanvasId).toBe('orders');
    expect(nav().breadcrumb.map((b) => b.canvasId)).toEqual([ROOT_CANVAS_KEY, 'orders']);
  });

  it('and to the root when no entry below it is left', async () => {
    await controller.open(props(handed(shop())));
    nav().diveIn('orders');
    nav().diveIn('payments');
    controller.setFiles(handed({ [M]: main([svc('web'), svc('db')]) }));
    await settle();
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(nav().breadcrumb.map((b) => b.canvasId)).toEqual([ROOT_CANVAS_KEY]);
  });

  it('keeps the selected nodes and edges the shown canvas still has, and drops the rest', async () => {
    await controller.open(props(handed(shop())));
    const kept = edgeKeyOf('web', undefined, 'db', undefined);
    const gone = edgeKeyOf('web', undefined, 'cache', undefined);
    session.canvas.setState({ selectedNodeIds: new Set(['web', 'cache']), selectedEdgeKeys: new Set([kept, gone]) });

    controller.setFiles(handed({ ...shop(), [M]: main([svc('web'), svc('db'), { id: 'orders', ref: 'orders.yaml' }], [edge('web', 'db')]) }));
    await settle();
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['web']);
    expect([...session.canvas.getState().selectedEdgeKeys]).toEqual([kept]);
  });

  it('a changed type file reloads the project\'s own types', async () => {
    await controller.open(props(handed({ ...shop(), [T]: widget('Widget') })));
    const displayName = () => session.types.getState().registry?.resolve('custom/widget')?.metadata.displayName;
    expect(displayName()).toBe('Widget');

    controller.setFiles(handed({ ...shop(), [T]: widget('Gadget') }));
    await settle();
    expect(displayName()).toBe('Gadget');
    expect(typesSpy()).toHaveBeenCalledWith(file().fs);
  });

  it('an enabled diff overlay recomputes against the new copy', async () => {
    await controller.open(props(handed(shop())));
    const own = new Map([...file().project!.canvases].map(([id, c]) => [id, c.data]));
    session.diff.getState().computeFromCanvases(own, 'HEAD');
    expect(session.diff.getState().projectDiff!.summary.nodesAdded).toBe(0);

    controller.setFiles(handed({ ...shop(), [M]: main([svc('web'), svc('db'), svc('cache'), svc('queue'), { id: 'orders', ref: 'orders.yaml' }]) }));
    await settle();
    expect(session.diff.getState().enabled).toBe(true);
    expect(session.diff.getState().projectDiff!.summary.nodesAdded).toBe(1);
  });
});

describe('failures', () => {
  const broken = { [M]: 'apiVersion: archcanvas/v1\nnodes: [ {\n' };

  it('a broken root gives load-failed, and the next good copy opens afresh', async () => {
    await controller.open(props(handed(broken)));
    expect(file().status).toBe('error');
    expect(events).toEqual([{ type: 'error', code: 'load-failed', message: file().error, fatal: false }]);
    expect(file().error).toBeTruthy();

    openSpy().mockClear();
    controller.setFiles(handed(shop()));
    await settle();
    expect(openSpy()).toHaveBeenCalledTimes(1);
    expect(file().status).toBe('loaded');
    expect(events.slice(1)).toEqual([{ type: 'ready', contractVersion: 1, version }]);
  });

  it('a broken root on a reload gives load-failed, and the next good copy opens afresh, its level repaired', async () => {
    await controller.open(props(handed(shop())));
    nav().diveIn('orders');
    nav().diveIn('payments');
    controller.setFiles(handed(broken));
    await settle();
    expect(events.slice(1)).toEqual([{ type: 'error', code: 'load-failed', message: file().error, fatal: false }]);

    openSpy().mockClear();
    const { [P]: _gone, ...rest } = shop('Fixed');
    controller.setFiles(handed({ ...rest, [O]: canvasFile('orders', [svc('api')]) }));
    await settle();
    expect(openSpy()).toHaveBeenCalledTimes(1);
    expect(file().status).toBe('loaded');
    expect(file().project!.root.data.project?.name).toBe('Fixed');
    expect(nav().currentCanvasId).toBe('orders');
    expect(events).toHaveLength(2);
  });

  it('files without archcanvas/main.yaml give no-project, and hold nothing new', async () => {
    await controller.open(props(handed({ [O]: canvasFile('orders', []), '.archcanvas/main.yaml': main([svc('old')]) })));
    expect(events).toEqual([{ type: 'error', code: 'no-project', message: expect.any(String), fatal: false }]);
    expect(openSpy()).not.toHaveBeenCalled();

    controller.setFiles(handed(shop()));
    await settle();
    expect(events.slice(1)).toEqual([{ type: 'ready', contractVersion: 1, version }]);
    controller.setFiles(handed({ [O]: canvasFile('orders', []) }));
    expect(events.slice(2)).toEqual([{ type: 'error', code: 'no-project', message: expect.any(String), fatal: false }]);
    // The copy on screen is still the one held: handing it again changes nothing.
    loadSpy().mockClear();
    controller.setFiles(handed(shop()));
    await settle();
    expect(loadSpy()).not.toHaveBeenCalled();
    expect(nodeIds(ROOT_CANVAS_KEY)).toEqual(['web', 'db', 'cache', 'orders']);
  });

  it('a copy over the limits gives files-refused, and the held copy stays on screen', async () => {
    await controller.open(props(handed(shop())));
    loadSpy().mockClear();
    const extra = Object.fromEntries(Array.from({ length: MAX_FILES }, (_, i) => [`archcanvas/extra-${i}.yaml`, 'x']));
    controller.setFiles(handed({ ...shop('Too big'), ...extra }));
    await settle();
    expect(events.slice(1)).toEqual([{ type: 'error', code: 'files-refused', message: expect.stringContaining(`${MAX_FILES}`), fatal: false }]);
    expect(loadSpy()).not.toHaveBeenCalled();
    expect(file().status).toBe('loaded');
    expect(file().project!.root.data.project?.name).toBe('Shop');
  });

  const tooMany = (name: string) =>
    handed({ ...shop(name), ...Object.fromEntries(Array.from({ length: MAX_FILES }, (_, i) => [`archcanvas/extra-${i}.yaml`, 'x'])) });

  it('a refused prop, then a re-render with an equal new array, gives exactly one error', async () => {
    await controller.open(props(tooMany('Too big')));
    expect(errors()).toEqual([{ type: 'error', code: 'files-refused', message: expect.any(String), fatal: false }]);
    controller.update(props(tooMany('Too big')));
    controller.update(props(tooMany('Too big')));
    expect(errors()).toHaveLength(1);
    // A prop that does change is judged again.
    controller.update(props(tooMany('Still too big')));
    expect(errors()).toHaveLength(2);
    expect(errors()[1]).toMatchObject({ code: 'files-refused' });
  });

  it('a copy turned away, handed again with the same content, gives no second error', async () => {
    await controller.open(props(handed(shop())));
    controller.setFiles(tooMany('Too big'));
    controller.setFiles(tooMany('Too big'));
    expect(errors()).toHaveLength(1);
    // Once another copy is handed, the same refused content is refused again.
    controller.setFiles(handed(shop()));
    controller.setFiles(tooMany('Too big'));
    expect(errors()).toHaveLength(2);

    const noMain = () => handed({ [O]: canvasFile('orders', []) });
    controller.setFiles(noMain());
    controller.setFiles(noMain());
    expect(errors().slice(2)).toEqual([{ type: 'error', code: 'no-project', message: expect.any(String), fatal: false }]);
    await settle();
    expect(loadSpy()).toHaveBeenCalledTimes(1);
  });

  it('a host re-render with an equal new array measures nothing', async () => {
    await controller.open(props(handed(shop())));
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    controller.update(props(handed(shop())));
    expect(encode).not.toHaveBeenCalled();
  });
});

describe('the load queue', () => {
  it('three copies during one load run only the first and the last', async () => {
    await controller.open(props(handed(shop('v1'))));
    loadedRoots = [];
    const held = holdNextLoad();
    controller.setFiles(handed(shop('v2')));
    await vi.waitFor(() => expect(loadedRoots).toHaveLength(1));
    controller.setFiles(handed(shop('v3')));
    controller.setFiles(handed(shop('v4')));
    held.release();
    await settle();
    expect(loadedRoots).toEqual([shop('v2')[M], shop('v4')[M]]);
    expect(file().project!.root.data.project?.name).toBe('v4');
  });

  it('a copy handed back to the one loading runs nothing more', async () => {
    await controller.open(props(handed(shop('v1'))));
    loadedRoots = [];
    const held = holdNextLoad();
    controller.setFiles(handed(shop('v2')));
    await vi.waitFor(() => expect(loadedRoots).toHaveLength(1));
    controller.setFiles(handed(shop('v3')));
    controller.setFiles(handed(shop('v2')));
    held.release();
    await settle();
    expect(loadedRoots).toEqual([shop('v2')[M]]);
    expect(file().project!.root.data.project?.name).toBe('v2');
  });

  it('dispose() mid-load sends nothing more and runs no waiting copy', async () => {
    const held = holdNextLoad();
    const opening = controller.open(props(handed(shop('v1'))));
    await vi.waitFor(() => expect(loadedRoots).toHaveLength(1));
    controller.setFiles(handed(shop('v2')));
    controller.dispose();
    held.release();
    await opening;
    await settle();
    expect(events).toEqual([]);
    expect(loadedRoots).toEqual([shop('v1')[M]]);
    // Later calls do nothing.
    controller.setFiles(handed(shop('v3')));
    controller.update(props(handed(shop('v4')), { mode: 'edit' }));
    await settle();
    expect(events).toEqual([]);
    expect(loadedRoots).toEqual([shop('v1')[M]]);
  });

  it('dispose() mid-reload applies nothing of what follows the load', async () => {
    await controller.open(props(handed(shop())));
    nav().diveIn('orders');
    nav().diveIn('payments');
    const held = holdNextLoad();
    const { [P]: _gone, ...rest } = shop();
    controller.setFiles(handed({ ...rest, [O]: canvasFile('orders', [svc('api')]) }));
    await vi.waitFor(() => expect(loadedRoots).toHaveLength(2));
    controller.dispose();
    held.release();
    await settle();
    // The session's own reload finishes; the controller's repair after it does not run.
    expect(file().getCanvas('payments')).toBeUndefined();
    expect(nav().currentCanvasId).toBe('payments');
    expect(events).toHaveLength(1);
  });
});

describe('an extending project', () => {
  const REV_A = 'a'.repeat(40);
  const REV_B = 'b'.repeat(40);
  const REV_C = 'c'.repeat(40);
  const pin = (rev: string) => ({ git: 'https://github.com/acme/core', rev });
  const withOrders = (checkout: string) => ({
    [M]: main([svc('api'), { id: 'orders', ref: 'orders.yaml' }], [], 'Core'),
    [O]: canvasFile('orders', [svc('checkout', { displayName: checkout })]),
  });
  const fake = fakeGitHub([
    {
      owner: 'acme',
      repo: 'core',
      commits: { [REV_A]: withOrders('Checkout'), [REV_B]: withOrders('Checkout v2'), [REV_C]: { [M]: main([svc('api')], [], 'Core') } },
    },
  ]);

  /** The app's files with its base vendored at `rev`, as the CLI leaves them: what a host hands. */
  async function app(rev: string): Promise<ProjectFile[]> {
    const fs = new InMemoryFileSystem('app');
    fs.seed({ [M]: y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: pin(rev) }, nodes: [] }) });
    await ensurePin(fs, parsePin('core', pin(rev)), { fetch: fake.fetch, tokenFor: async () => undefined });
    return Promise.all((await fs.listFilesRecursive('archcanvas')).map(async (path) => ({ path, content: await fs.readFile(path) })));
  }

  const shown = (canvasId: string) =>
    session.base.getState().canvases.get(canvasId)?.nodes?.map((n) => ('displayName' in n && n.displayName) || n.id);

  it('a base-only canvas stays the current one when the base pin changes and still has it', async () => {
    await controller.open(props(await app(REV_A)));
    await settle();
    expect(session.base.getState().status).toBe('ready');
    nav().diveIn('orders');
    expect(nav().currentCanvasId).toBe('orders');
    const next = await app(REV_B);
    const requests = fake.requests.length;

    controller.setFiles(next);
    await settle();
    expect(session.base.getState().status).toBe('ready');
    expect(shown('orders')).toEqual(['Checkout v2']);
    expect(nav().currentCanvasId).toBe('orders');
    expect(nav().breadcrumb.map((b) => b.canvasId)).toEqual([ROOT_CANVAS_KEY, 'orders']);
    // The base came from the handed files: nothing was downloaded.
    expect(fake.requests.length).toBe(requests);
  });

  it('climbs to the root when the new base no longer has it', async () => {
    await controller.open(props(await app(REV_A)));
    await settle();
    nav().diveIn('orders');
    controller.setFiles(await app(REV_C));
    await settle();
    expect(session.base.getState().status).toBe('ready');
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });
});
