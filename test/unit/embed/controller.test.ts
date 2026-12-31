import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import { createContractController, type ContractController, type ControllerProps } from '@/embed/controller';
import { CONTRACT_VERSION, type ArchCanvasEvent, type ProjectFile } from '@/embed/contract';
import { projectIssues } from '@/core/overlay/projectIssues';
import { setHandedBaseline } from '@/session/handedBaseline';
import { registerCanvasCommands } from '@/session/canvasCommands';
import { finishCanvasChange, startCanvasChange } from '@/lib/canvasChange';
import { MAX_FILES } from '@/storage/pins/github';
import { ensurePin } from '@/storage/pins/ensurePin';
import { parsePin } from '@/storage/pins/pin';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { createPinOpener } from '@/storage/pins/opener';
import { edgeKeyOf } from '@/types/edgeKey';
import { fakeGitHub } from '../../helpers/fakeGitHub';
import { createTestSession } from '../../helpers/session';
import type { StoreApi } from 'zustand';
import type { Session } from '@/session';
import type { DiffSummary } from '@/core/diff/types';
import { version } from '../../../package.json';

// Both call through; a test reads which runs started, and waits for them.
vi.mock('@/core/overlay/projectIssues', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/core/overlay/projectIssues')>();
  return { ...real, projectIssues: vi.fn(real.projectIssues) };
});
vi.mock('@/session/handedBaseline', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/session/handedBaseline')>();
  return { ...real, setHandedBaseline: vi.fn(real.setHandedBaseline) };
});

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
/** The diff overlay as it was when `ready` was sent. */
let atReady: { enabled: boolean; baseRef: string; summary: DiffSummary | undefined } | undefined;

const file = () => session.file.getState();
const nav = () => session.navigation.getState();
const loadSpy = () => vi.mocked(file().loadProject);
const openSpy = () => vi.mocked(file().openProject);
const typesSpy = () => vi.mocked(session.types.getState().reloadProjectLocal);
const issuesSpy = () => vi.mocked(projectIssues);
const baselineSpy = () => vi.mocked(setHandedBaseline);
const nodeIds = (canvasId: string) => file().getCanvas(canvasId)?.data.nodes?.map((n) => n.id);
const errors = () => events.filter((e) => e.type === 'error');
/** The events about the copies themselves: `ready` and errors, without the state events that follow `ready`. */
const lifecycle = () => events.filter((e) => e.type === 'ready' || e.type === 'error');
const ofType = <T extends ArchCanvasEvent['type']>(type: T) =>
  events.filter((e): e is Extract<ArchCanvasEvent, { type: T }> => e.type === type);
const diff = () => session.diff.getState();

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
  const spies = [openSpy(), loadSpy(), typesSpy(), issuesSpy(), baselineSpy()];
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
  // Back to calling through, with no once-only implementation left by an earlier test.
  issuesSpy().mockReset();
  baselineSpy().mockReset();
  atReady = undefined;
  controller = createContractController(session, {
    onEvent: (e) => {
      events.push(e);
      if (e.type === 'ready') atReady = { enabled: diff().enabled, baseRef: diff().baseRef, summary: diff().projectDiff?.summary };
    },
  });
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
    expect(lifecycle()).toEqual([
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
    expect(lifecycle()).toEqual([{ type: 'ready', contractVersion: 1, version }]);
    expect(file().status).toBe('loaded');
    expect(session.canEdit().ok).toBe(false);
    expect(file().source!.capabilities).toMatchObject({ write: false, watch: false });
    expect(nodeIds(ROOT_CANVAS_KEY)).toEqual(['web', 'db', 'cache', 'orders']);

    controller.setFiles(handed(shop('Shop v2')));
    await settle();
    expect(file().project!.root.data.project?.name).toBe('Shop v2');
    expect(lifecycle()).toHaveLength(1);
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
    await settle();
    const sent = events.length;
    openSpy().mockClear();
    loadSpy().mockClear();
    controller.setFiles([...handed(shop())].reverse());
    controller.update(props(handed(shop())));
    await settle();
    expect(openSpy()).not.toHaveBeenCalled();
    expect(loadSpy()).not.toHaveBeenCalled();
    expect(events).toHaveLength(sent);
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
    const kept = edgeKeyOf({ node: 'web' }, { node: 'db' });
    const gone = edgeKeyOf({ node: 'web' }, { node: 'cache' });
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
    expect(lifecycle()).toEqual([{ type: 'error', code: 'load-failed', message: file().error, fatal: false }]);
    expect(file().error).toBeTruthy();

    openSpy().mockClear();
    controller.setFiles(handed(shop()));
    await settle();
    expect(openSpy()).toHaveBeenCalledTimes(1);
    expect(file().status).toBe('loaded');
    expect(lifecycle().slice(1)).toEqual([{ type: 'ready', contractVersion: 1, version }]);
  });

  it('a broken root on a reload gives load-failed, and the next good copy opens afresh, its level repaired', async () => {
    await controller.open(props(handed(shop())));
    nav().diveIn('orders');
    nav().diveIn('payments');
    controller.setFiles(handed(broken));
    await settle();
    expect(lifecycle().slice(1)).toEqual([{ type: 'error', code: 'load-failed', message: file().error, fatal: false }]);

    openSpy().mockClear();
    const { [P]: _gone, ...rest } = shop('Fixed');
    controller.setFiles(handed({ ...rest, [O]: canvasFile('orders', [svc('api')]) }));
    await settle();
    expect(openSpy()).toHaveBeenCalledTimes(1);
    expect(file().status).toBe('loaded');
    expect(file().project!.root.data.project?.name).toBe('Fixed');
    expect(nav().currentCanvasId).toBe('orders');
    expect(lifecycle()).toHaveLength(2);
  });

  it('a broken root on a reload sends that copy\'s issues: the one error core gives on its files', async () => {
    await controller.open(props(handed(shop())));
    await settle();
    expect(ofType('issues')).toHaveLength(1);
    controller.setFiles(handed(broken));
    await settle();
    expect(events.slice(-2).map((e) => e.type)).toEqual(['error', 'issues']);

    const fs = new InMemoryFileSystem('copy');
    fs.replaceAll(broken);
    const open = createPinOpener(fs, { fetch: () => Promise.reject(new Error('offline')), tokenFor: async () => undefined, mayDownload: false });
    const expected = await projectIssues(fs, open);
    expect(expected.findings).toEqual([{ id: 'project-unloadable', severity: 'error', message: expect.any(String) }]);
    expect(ofType('issues').at(-1)).toEqual({ type: 'issues', ...expected });
  });

  it('files without archcanvas/main.yaml give no-project, and hold nothing new', async () => {
    await controller.open(props(handed({ [O]: canvasFile('orders', []), '.archcanvas/main.yaml': main([svc('old')]) })));
    expect(events).toEqual([{ type: 'error', code: 'no-project', message: expect.any(String), fatal: false }]);
    expect(openSpy()).not.toHaveBeenCalled();

    controller.setFiles(handed(shop()));
    await settle();
    expect(lifecycle().slice(1)).toEqual([{ type: 'ready', contractVersion: 1, version }]);
    controller.setFiles(handed({ [O]: canvasFile('orders', []) }));
    expect(lifecycle().slice(2)).toEqual([{ type: 'error', code: 'no-project', message: expect.any(String), fatal: false }]);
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
    expect(lifecycle().slice(1)).toEqual([{ type: 'error', code: 'files-refused', message: expect.stringContaining(`${MAX_FILES}`), fatal: false }]);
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
    expect(lifecycle()).toHaveLength(1);
  });
});

describe('an extending project', () => {
  const REV_A = 'a'.repeat(40);
  const REV_B = 'b'.repeat(40);
  const REV_C = 'c'.repeat(40);
  const REV_D = 'd'.repeat(40);
  const pin = (rev: string) => ({ git: 'https://github.com/acme/core', rev });
  const withOrders = (checkout: string) => ({
    [M]: main([svc('api'), { id: 'orders', ref: 'orders.yaml' }], [], 'Core'),
    [O]: canvasFile('orders', [svc('checkout', { displayName: checkout })]),
  });
  const fake = fakeGitHub([
    {
      owner: 'acme',
      repo: 'core',
      commits: {
        [REV_A]: withOrders('Checkout'),
        [REV_B]: withOrders('Checkout v2'),
        [REV_C]: { [M]: main([svc('api')], [], 'Core') },
        // The ref node's id is not its file's name.
        [REV_D]: {
          [M]: main([svc('api'), { id: 'orders', ref: 'orders-service.yaml' }], [], 'Core'),
          'archcanvas/orders-service.yaml': canvasFile('orders', [svc('checkout')]),
        },
      },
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
    controller.setFiles(await app(REV_B));
    await settle();
    expect(session.base.getState().status).toBe('ready');
    expect(shown('orders')).toEqual(['Checkout v2']);
    expect(nav().currentCanvasId).toBe('orders');
    expect(nav().breadcrumb.map((b) => b.canvasId)).toEqual([ROOT_CANVAS_KEY, 'orders']);
  });

  it('with its vendored base missing, calls no fetch: ready and issues come, and issues has the CLI\'s base-unreachable', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
    // Only the root: the copy the CLI would vendor under archcanvas/vendor/ is not among the files, nor the baseline's.
    const unvendored = handed({ [M]: y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: pin(REV_A) }, nodes: [svc('web')] }) });
    await controller.open(props(unvendored, { baseline: handed({ [M]: y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: pin(REV_A) }, nodes: [] }) }) }));
    await settle();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(session.base.getState().status).toBe('not-saved');
    expect(lifecycle()).toEqual([{ type: 'ready', contractVersion: 1, version }]);
    expect(ofType('issues')).toEqual([
      {
        type: 'issues',
        findings: [{ id: 'base-unreachable', severity: 'error', message: expect.any(String) }],
        summary: { error: 1, critical: 0, warning: 0, info: 0, total: 1 },
      },
    ]);
  });

  it('a baseline whose vendored base was edited after it was saved gives a non-fatal load-failed, and is still compared with', async () => {
    const files = await app(REV_A);
    const baseline = await app(REV_B);
    const vendored = baseline.find((f) => f.path.endsWith(`${REV_B}/archcanvas/main.yaml`))!;
    vendored.content = main([svc('api'), svc('tampered')], [], 'Core');
    await controller.open(props(files, { baseline }));
    await settle();
    expect(errors()).toEqual([{ type: 'error', code: 'load-failed', message: expect.stringContaining("'core'"), fatal: false }]);
    expect(lifecycle().filter((e) => e.type === 'ready')).toHaveLength(1);
    expect(diff()).toMatchObject({ enabled: true, baseRef: 'baseline' });
    expect(diff().handed!.base).toBeUndefined();
  });

  it("a failure of the baseline's own base says so, so a host can tell it from its own files failing", async () => {
    const baseline = await app(REV_B);
    const vendored = baseline.find((f) => f.path.endsWith(`${REV_B}/archcanvas/main.yaml`))!;
    vendored.content = main([svc('api'), svc('tampered')], [], 'Core');
    await controller.open(props(await app(REV_A), { baseline }));
    await settle();
    const [failure] = errors();
    expect(failure).toMatchObject({ code: 'load-failed', fatal: false });
    expect((failure as { message: string }).message.startsWith("The baseline's base: ")).toBe(true);
    expect((failure as { message: string }).message).toContain("'core'");
  });

  it('a canvas only the base has is named by its file, as the CLI addresses it, and reveal takes that name', async () => {
    const files = await app(REV_D);
    await controller.open(props(files));
    await settle();
    expect(session.base.getState().status).toBe('ready');
    expect(file().project!.canvases.has('orders')).toBe(false);
    events = [];

    expect(controller.reveal('orders:checkout')).toBe(false);
    expect(controller.reveal('orders-service:checkout')).toBe(true);
    expect(nav().currentCanvasId).toBe('orders');
    expect(events).toEqual([
      { type: 'navigate', canvas: 'orders-service', path: ['main', 'orders-service'] },
      { type: 'selection', nodes: ['orders-service:checkout'], edges: [] },
    ]);

    // The CLI's address index over the same files, opened as the CLI opens them, names the node the same way.
    const fs = new InMemoryFileSystem('app');
    fs.replaceAll(Object.fromEntries(files.map((f) => [f.path, f.content])));
    const open = createPinOpener(fs, { fetch: () => Promise.reject(new Error('offline')), tokenFor: async () => undefined, mayDownload: false });
    const index = buildProjectIndex((await loadResolvedProject(fs, open)).project);
    expect(index.nodes.has('orders-service:checkout')).toBe(true);
    expect(index.nodes.has('orders:checkout')).toBe(false);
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

/** The root and orders, with a node of a type nobody defines in orders: a finding the shop doesn't have. */
const withMystery = () => ({ ...shop(), [O]: canvasFile('orders', [svc('api'), { id: 'mystery', type: 'nowhere/mystery' }, { id: 'payments', ref: 'payments.yaml' }]) });

describe('the state events', () => {
  it('ready is followed by one navigate, one selection and one issues, in that order', async () => {
    await controller.open(props(handed(shop())));
    await settle();
    expect(events.map((e) => e.type)).toEqual(['ready', 'navigate', 'selection', 'issues']);
    expect(events[1]).toEqual({ type: 'navigate', canvas: 'main', path: ['main'] });
    expect(events[2]).toEqual({ type: 'selection', nodes: [], edges: [] });
    expect(events[3]).toEqual({ type: 'issues', findings: expect.any(Array), summary: expect.objectContaining({ total: expect.any(Number) }) });
  });

  it('a change before ready is sent only as part of what follows ready', async () => {
    const held = holdNextLoad();
    const opening = controller.open(props(handed(shop())));
    await vi.waitFor(() => expect(loadedRoots).toHaveLength(1));
    session.canvas.getState().selectNodes(['web']);
    expect(events).toEqual([]);
    held.release();
    await opening;
    expect(events.slice(0, 3)).toEqual([
      { type: 'ready', contractVersion: 1, version },
      { type: 'navigate', canvas: 'main', path: ['main'] },
      { type: 'selection', nodes: ['main:web'], edges: [] },
    ]);
  });

  it('a dive sends one navigate; a selection sends one selection, and the same selection again none', async () => {
    await controller.open(props(handed(shop())));
    await settle();
    events = [];
    nav().diveIn('orders');
    expect(events).toEqual([{ type: 'navigate', canvas: 'orders', path: ['main', 'orders'] }]);

    session.canvas.getState().selectNodes(['api']);
    session.canvas.getState().selectNodes(['api']);
    session.canvas.getState().highlightEdges(['x']);
    expect(events.slice(1)).toEqual([{ type: 'selection', nodes: ['orders:api'], edges: [] }]);

    nav().goUp();
    session.canvas.getState().selectEdge(edge('web', 'db'));
    expect(events.slice(2)).toEqual([
      // Going up clears the selection first, then moves.
      { type: 'selection', nodes: [], edges: [] },
      { type: 'navigate', canvas: 'main', path: ['main'] },
      { type: 'selection', nodes: [], edges: ['main:web→main:db'] },
    ]);
  });

  it('a reload that renames a canvas\'s file sends navigate, though the level did not move', async () => {
    await controller.open(props(handed(shop())));
    nav().diveIn('orders');
    await settle();
    events = [];
    const { [O]: orders, ...rest } = shop();
    controller.setFiles(handed({ ...rest, [M]: main([svc('web'), svc('db'), svc('cache'), { id: 'orders', ref: 'svc-orders.yaml' }]), 'archcanvas/svc-orders.yaml': orders }));
    await settle();
    expect(nav().currentCanvasId).toBe('orders');
    expect(ofType('navigate')).toEqual([{ type: 'navigate', canvas: 'svc-orders', path: ['main', 'svc-orders'] }]);
  });
});

describe('issues', () => {
  /** The root with one node that names the given code and decision paths. */
  const withPaths = (codeRefs: string[], decisions: string[]): Record<string, string> => ({
    ...shop(),
    [M]: main(
      [svc('web', { codeRefs, ...(decisions.length ? { contains: ['db'] } : {}), enforcedBy: decisions.map((decision) => ({ kind: 'adr', decision })) }), svc('db'), svc('cache'), { id: 'orders', ref: 'orders.yaml' }],
      [edge('web', 'db'), edge('web', 'cache')],
    ),
  });
  const ruleIds = (type: 'coderef-missing' | 'decision-missing' | 'coderef-outside-root') =>
    ofType('issues').flatMap((e) => e.findings).filter((f) => f.id === type);

  it('does not check a code path outside archcanvas/ for existence, since the box never holds it', async () => {
    await controller.open(props(handed(withPaths(['src/missing.ts'], []))));
    await settle();
    expect(ofType('issues')).toHaveLength(1);
    expect(ruleIds('coderef-missing')).toEqual([]);
  });

  it('still checks a code path inside archcanvas/', async () => {
    await controller.open(props(handed(withPaths(['archcanvas/missing.md'], []))));
    await settle();
    expect(ruleIds('coderef-missing')).toHaveLength(1);
  });

  it('still reports an absolute code path as outside the root', async () => {
    await controller.open(props(handed(withPaths(['/abs/x.ts'], []))));
    await settle();
    expect(ruleIds('coderef-outside-root')).toHaveLength(1);
    expect(ruleIds('coderef-missing')).toEqual([]);
  });

  it('checks a decision path inside archcanvas/ and not one outside it', async () => {
    await controller.open(props(handed(withPaths([], ['docs/decisions/x.md', 'archcanvas/decisions/y.md']))));
    await settle();
    const missing = ruleIds('decision-missing');
    expect(missing).toHaveLength(1);
    expect(missing[0].message).toContain('archcanvas/decisions/y.md');
  });

  it('a reload with unchanged findings sends no issues, and changed findings send one', async () => {
    await controller.open(props(handed(shop())));
    await settle();
    expect(ofType('issues')).toHaveLength(1);

    controller.setFiles(handed(shop('Renamed')));
    await settle();
    expect(issuesSpy()).toHaveBeenCalledTimes(2);
    expect(ofType('issues')).toHaveLength(1);

    controller.setFiles(handed(withMystery()));
    await settle();
    const [before, after] = ofType('issues');
    expect(ofType('issues')).toHaveLength(2);
    expect(before.findings.some((f) => f.address === 'orders:mystery')).toBe(false);
    expect(after.findings.some((f) => f.address === 'orders:mystery')).toBe(true);
    expect(after.summary.total).toBe(after.findings.length);
  });

  it('runs on a copy of its own: a copy handed while it runs does not mix in', async () => {
    // The next copy is handed as `ready` arrives, so it replaces the files while the first run reads them.
    controller.dispose();
    let held!: { release: () => void };
    controller = createContractController(session, {
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'ready') {
          held = holdNextLoad();
          controller.setFiles(handed(withMystery()));
        }
      },
    });
    // `open` waits for the copy handed while it loaded, which is held.
    const opening = controller.open(props(handed(shop())));
    await vi.waitFor(() => expect(ofType('issues')).toHaveLength(1));
    expect(loadedRoots).toHaveLength(2);
    expect(ofType('issues')[0].findings.some((f) => f.address === 'orders:mystery')).toBe(false);

    held.release();
    await opening;
    await settle();
    expect(ofType('issues')).toHaveLength(2);
    expect(ofType('issues')[1].findings.some((f) => f.address === 'orders:mystery')).toBe(true);
  });

  it('a result for an older copy, arriving after a newer copy\'s, is dropped', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = issuesSpy().getMockImplementation()!;
    issuesSpy().mockImplementationOnce(async (fs, open) => {
      await gate;
      return real(fs, open);
    });
    await controller.open(props(handed(withMystery())));
    controller.setFiles(handed(shop()));
    await vi.waitFor(() => expect(ofType('issues')).toHaveLength(1));
    expect(ofType('issues')[0].findings.some((f) => f.address === 'orders:mystery')).toBe(false);

    release();
    await settle();
    expect(issuesSpy()).toHaveBeenCalledTimes(2);
    expect(ofType('issues')).toHaveLength(1);
  });

  it('a run that throws is logged, and the next copy\'s findings are still sent', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    issuesSpy().mockImplementationOnce(() => Promise.reject(new Error('the check broke')));
    await controller.open(props(handed(shop())));
    await settle();
    expect(ofType('issues')).toEqual([]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('[embed]'), expect.objectContaining({ message: 'the check broke' }));

    controller.setFiles(handed(withMystery()));
    await settle();
    expect(ofType('issues')).toHaveLength(1);
  });
});

describe('the baseline', () => {
  /** Against the shop: cache is added, old removed, and db changed. */
  const before = () => ({ ...shop(), [M]: main([svc('web'), svc('db', { displayName: 'Old' }), svc('old'), { id: 'orders', ref: 'orders.yaml' }], [edge('web', 'db')]) });
  const counts = () => {
    const s = diff().projectDiff?.summary;
    return s && { added: s.nodesAdded, removed: s.nodesRemoved, modified: s.nodesModified };
  };

  it('is compared with, the overlay on at ready, with what was added, removed and changed', async () => {
    await controller.open(props(handed(shop()), { baseline: handed(before()) }));
    expect(atReady).toEqual({ enabled: true, baseRef: 'baseline', summary: expect.objectContaining({ nodesAdded: 1, nodesRemoved: 1, nodesModified: 1 }) });
    expect(errors()).toEqual([]);
  });

  it('ready waits for a baseline still being handed over when the copy has loaded', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = baselineSpy().getMockImplementation()!;
    baselineSpy().mockImplementationOnce(async (s, files) => {
      await gate;
      return real(s, files);
    });
    const opening = controller.open(props(handed(shop()), { baseline: handed(before()) }));
    // The copy has loaded; the held hand-over is all that `ready` waits for.
    await vi.waitFor(() => expect(openSpy()).toHaveBeenCalledTimes(1));
    await openSpy().mock.results[0].value;
    await new Promise((r) => setTimeout(r, 0));
    expect(file().status).toBe('loaded');
    expect(events).toEqual([]);

    release();
    await opening;
    expect(atReady).toEqual({ enabled: true, baseRef: 'baseline', summary: expect.objectContaining({ nodesAdded: 1, nodesRemoved: 1, nodesModified: 1 }) });
  });

  it('a baseline changed while ready waits is the one ready finds compared with', async () => {
    const gates: (() => void)[] = [];
    const real = baselineSpy().getMockImplementation()!;
    const held = async (s: Session, files: Parameters<typeof setHandedBaseline>[1]) => {
      await new Promise<void>((r) => gates.push(r));
      return real(s, files);
    };
    baselineSpy().mockImplementationOnce(held).mockImplementationOnce(held);
    const files = handed(shop());
    const opening = controller.open(props(files, { baseline: handed(before()) }));
    await vi.waitFor(() => expect(openSpy()).toHaveBeenCalledTimes(1));
    await openSpy().mock.results[0].value;
    await new Promise((r) => setTimeout(r, 0));
    // Against this one, only cache is new.
    controller.update(props(files, { baseline: handed({ ...shop(), [M]: main([svc('web'), svc('db'), { id: 'orders', ref: 'orders.yaml' }]) }) }));
    expect(gates).toHaveLength(2);

    gates[0]();
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual([]);
    gates[1]();
    await opening;
    expect(atReady).toEqual({ enabled: true, baseRef: 'baseline', summary: expect.objectContaining({ nodesAdded: 1, nodesRemoved: 0, nodesModified: 0 }) });
  });

  it('a new baseline recomputes, an equal one does nothing, and a removed one turns the overlay off', async () => {
    const files = handed(shop());
    await controller.open(props(files, { baseline: handed(before()) }));
    expect(counts()).toEqual({ added: 1, removed: 1, modified: 1 });

    controller.update(props(files, { baseline: handed({ ...shop(), [M]: main([svc('web'), svc('db'), { id: 'orders', ref: 'orders.yaml' }]) }) }));
    await settle();
    expect(diff().enabled).toBe(true);
    expect(counts()).toEqual({ added: 1, removed: 0, modified: 0 });

    baselineSpy().mockClear();
    controller.update(props(files, { baseline: handed({ ...shop(), [M]: main([svc('web'), svc('db'), { id: 'orders', ref: 'orders.yaml' }]) }) }));
    await settle();
    expect(baselineSpy()).not.toHaveBeenCalled();

    controller.update(props(files));
    await settle();
    expect(diff().enabled).toBe(false);
    expect(diff().handed).toBeNull();
  });

  it('arriving after ready, where there was none, turns the overlay on', async () => {
    const files = handed(shop());
    await controller.open(props(files));
    expect(atReady!.enabled).toBe(false);
    controller.update(props(files, { baseline: handed(before()) }));
    await settle();
    expect(diff()).toMatchObject({ enabled: true, baseRef: 'baseline' });
    expect(counts()).toEqual({ added: 1, removed: 1, modified: 1 });
  });

  it('a changed baseline leaves an overlay the viewer turned off, off', async () => {
    const files = handed(shop());
    await controller.open(props(files, { baseline: handed(before()) }));
    diff().disable();
    controller.update(props(files, { baseline: handed(shop()) }));
    await settle();
    expect(diff().enabled).toBe(false);
    expect(diff().handed).not.toBeNull();
  });

  it.each([
    ['no files', {}],
    ['no canvas file, only a type file', { [T]: widget('Widget') }],
  ])('with %s counts every node as added, and each new copy recomputes the count', async (_, record) => {
    await controller.open(props(handed({ [M]: main([svc('web')]) }), { baseline: handed(record) }));
    expect(atReady).toMatchObject({ enabled: true, baseRef: 'baseline' });
    expect(counts()).toEqual({ added: 1, removed: 0, modified: 0 });

    controller.setFiles(handed({ [M]: main([svc('web'), svc('db'), svc('cache')]) }));
    await settle();
    expect(diff()).toMatchObject({ enabled: true, baseRef: 'baseline' });
    expect(counts()).toEqual({ added: 3, removed: 0, modified: 0 });
  });

  it('a hand-over that rejects is logged, and blocks neither ready nor the next load', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    baselineSpy().mockRejectedValueOnce(new Error('the hand-over broke'));
    const files = handed(shop());
    await controller.open(props(files, { baseline: handed(before()) }));
    expect(lifecycle()).toEqual([{ type: 'ready', contractVersion: 1, version }]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('[embed]'), expect.objectContaining({ message: 'the hand-over broke' }));

    controller.setFiles(handed(withMystery()));
    await settle();
    expect(nodeIds('orders')).toContain('mystery');
    expect(ofType('issues').at(-1)!.findings.some((f) => f.address === 'orders:mystery')).toBe(true);

    // The next baseline still reaches the session's diff.
    controller.update(props(files, { baseline: handed(withMystery()) }));
    await settle();
    expect(baselineSpy()).toHaveBeenCalledTimes(2);
    expect(diff().handed?.canvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('a baseline over the limits gives files-refused, and the one held stays', async () => {
    const files = handed(shop());
    await controller.open(props(files, { baseline: handed(before()) }));
    const extra = Object.fromEntries(Array.from({ length: MAX_FILES }, (_, i) => [`archcanvas/extra-${i}.yaml`, 'x']));
    controller.update(props(files, { baseline: handed({ ...shop(), ...extra }) }));
    await settle();
    expect(errors()).toEqual([{ type: 'error', code: 'files-refused', message: expect.stringContaining(`${MAX_FILES}`), fatal: false }]);
    expect(diff().enabled).toBe(true);
    expect(counts()).toEqual({ added: 1, removed: 1, modified: 1 });
  });

  it('stays on across a fresh open after a failed reload', async () => {
    await controller.open(props(handed(shop()), { baseline: handed(before()) }));
    controller.setFiles(handed({ [M]: 'apiVersion: archcanvas/v1\nnodes: [ {\n' }));
    await settle();
    expect(lifecycle().at(-1)).toMatchObject({ code: 'load-failed' });
    controller.setFiles(handed(shop()));
    await settle();
    expect(openSpy()).toHaveBeenCalledTimes(2);
    expect(diff()).toMatchObject({ enabled: true, baseRef: 'baseline' });
    expect(counts()).toEqual({ added: 1, removed: 1, modified: 1 });
  });
});

describe('reveal', () => {
  const fitView = vi.fn();
  const getNode = vi.fn((id: string) => ({ id }));
  beforeEach(() => {
    fitView.mockClear();
    session.view.reactFlow = { fitView, getNode } as unknown as Session['view']['reactFlow'];
  });

  it("selects a node on another canvas and leaves the fit to it for that canvas's arrival", async () => {
    await controller.open(props(handed(shop())));
    await settle();
    events = [];
    expect(controller.reveal('orders:api')).toBe(true);
    expect(nav().currentCanvasId).toBe('orders');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['api']);
    await settle();
    expect(fitView).not.toHaveBeenCalled();
    expect(session.view.focus?.canvasId).toBe('orders');
    session.view.focus!.fit();
    expect(fitView).toHaveBeenCalledWith(expect.objectContaining({ nodes: [{ id: 'api' }] }));
    expect(events).toEqual([
      { type: 'navigate', canvas: 'orders', path: ['main', 'orders'] },
      { type: 'selection', nodes: ['orders:api'], edges: [] },
    ]);
  });

  it("a canvas-only address shows that canvas, and leaves a whole-canvas fit for that canvas's arrival", async () => {
    await controller.open(props(handed(shop())));
    const command = vi.fn();
    registerCanvasCommands(session.view, command);
    expect(controller.reveal('payments')).toBe(true);
    expect(nav().currentCanvasId).toBe('payments');
    expect(nav().breadcrumb.map((b) => b.canvasId)).toEqual([ROOT_CANVAS_KEY, 'payments']);
    await settle();
    expect(command).not.toHaveBeenCalled();
    expect(session.view.focus?.canvasId).toBe('payments');
    session.view.focus!.fit();
    expect(command).toHaveBeenCalledWith({ type: 'fit-view' });
    expect(fitView).not.toHaveBeenCalled();
  });

  it('a bad address, an unknown canvas or a missing node gives false and changes nothing', async () => {
    await controller.open(props(handed(shop())));
    expect(controller.reveal('')).toBe(false);
    expect(controller.reveal(':web')).toBe(false);
    expect(controller.reveal('main:')).toBe(false);
    expect(controller.reveal('nowhere:web')).toBe(false);
    expect(controller.reveal('main:ghost')).toBe(false);
    expect(controller.reveal('orders:web')).toBe(false);
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(controller.reveal('main:web')).toBe(true);
  });

  it('a canvas a ref node names but whose file is missing gives false, and stays where it is', async () => {
    const { [M]: _root, ...rest } = shop();
    await controller.open(props(handed({ ...rest, [M]: main([svc('web'), svc('db'), { id: 'orders', ref: 'orders.yaml' }, { id: 'x', ref: 'missing.yaml' }]) })));
    await settle();
    expect(file().status).toBe('loaded');
    events = [];
    expect(controller.reveal('missing')).toBe(false);
    expect(controller.reveal('missing:anything')).toBe(false);
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(events).toEqual([]);
    expect(controller.reveal('orders')).toBe(true);
  });

  it('a climb off a canvas new files removed drops a reveal still waiting for a canvas change: the climb stands', async () => {
    await controller.open(props(handed(shop())));
    await settle();
    nav().diveIn('orders');
    nav().diveIn('payments');
    // A dive still zooming away holds the lock: the reveal waits for it.
    expect(startCanvasChange(session, () => undefined)).toBe(true);
    expect(controller.reveal('main:web')).toBe(true);
    expect(nav().currentCanvasId).toBe('payments');

    const { [P]: _gone, ...rest } = shop();
    controller.setFiles(handed({ ...rest, [O]: canvasFile('orders', [svc('api')]) }));
    await settle();
    expect(nav().currentCanvasId).toBe('orders');
    finishCanvasChange(session, 0);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(nav().currentCanvasId).toBe('orders');
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
  });

  it('gives false before ready, even once the project is loaded', async () => {
    const held = holdNextLoad();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = baselineSpy().getMockImplementation()!;
    baselineSpy().mockImplementationOnce(async (s, files) => {
      await gate;
      return real(s, files);
    });
    const opening = controller.open(props(handed(shop()), { baseline: handed(shop()) }));
    await vi.waitFor(() => expect(loadedRoots).toHaveLength(1));
    expect(controller.reveal('main:web')).toBe(false);

    held.release();
    // Loaded, and `ready` still waits for the baseline.
    await openSpy().mock.results[0].value;
    await new Promise((r) => setTimeout(r, 0));
    expect(file().status).toBe('loaded');
    expect(controller.reveal('main:web')).toBe(false);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);

    release();
    await opening;
    expect(controller.reveal('main:web')).toBe(true);
  });
});

describe('the rest of the handle', () => {
  it('fitView reaches the canvas command, and does nothing before ready', async () => {
    const command = vi.fn();
    registerCanvasCommands(session.view, command);
    const held = holdNextLoad();
    const opening = controller.open(props(handed(shop())));
    await vi.waitFor(() => expect(loadedRoots).toHaveLength(1));
    controller.fitView();
    expect(command).not.toHaveBeenCalled();
    held.release();
    await opening;
    controller.fitView();
    expect(command).toHaveBeenCalledWith({ type: 'fit-view' });
  });

  it('openExternal sends the link to the host', async () => {
    await controller.open(props(handed(shop())));
    controller.openExternal('https://example.com/docs');
    expect(ofType('openExternal')).toEqual([{ type: 'openExternal', url: 'https://example.com/docs' }]);
  });

  it('a settings port reads its seed, and sends settings once per write', async () => {
    const port = controller.settingsPort({ sidebarWidth: 'wide' });
    expect(port.read()).toEqual({ sidebarWidth: 'wide' });
    const next = { leftPanelCollapsed: true, rightPanelCollapsed: false, showStatusBar: true, sidebarWidth: 'wide', statusBarDensity: 'compact', toolbarButtonSize: 36, nodeTextScale: 1 } as const;
    port.write(next, { leftPanelCollapsed: true });
    port.write(next, { statusBarDensity: 'compact' });
    expect(ofType('settings')).toEqual([{ type: 'settings', settings: next }, { type: 'settings', settings: next }]);
    expect(port.read()).toEqual(next);
    expect(controller.settingsPort().read()).toEqual({});
  });

  it('nothing is sent after dispose(), and the controller stops listening to the session', async () => {
    const unsubscribes: (() => void)[] = [];
    /** Records each unsubscribe `store` hands out. */
    function track<S>(store: StoreApi<S>): void {
      const subscribe = store.subscribe;
      vi.spyOn(store, 'subscribe').mockImplementation((listener) => {
        const stop = vi.fn(subscribe(listener));
        unsubscribes.push(stop);
        return stop;
      });
    }
    track(session.navigation);
    track(session.canvas);
    const command = vi.fn();
    registerCanvasCommands(session.view, command);
    const fitView = vi.fn();
    session.view.reactFlow = { fitView } as unknown as Session['view']['reactFlow'];
    // The controller subscribes as `open` starts; what the session starts later subscribes too.
    const opening = controller.open(props(handed(shop()), { baseline: handed(shop()) }));
    const mine = [...unsubscribes];
    await opening;
    expect(mine).toHaveLength(2);
    const port = controller.settingsPort();
    controller.setFiles(handed(withMystery()));
    // A canvas-only reveal leaves its fit waiting on session.view for the canvas's arrival, which only a mounted
    // Canvas runs. In the box the Canvas unmounts before the controller is disposed, and the session's dispose then
    // clears the focus; no Canvas is mounted here, so this pins only that the controller itself sends no fit later.
    expect(controller.reveal('payments')).toBe(true);
    controller.dispose();
    const sent = events.length;
    for (const stop of mine) expect(stop).toHaveBeenCalledTimes(1);

    nav().diveIn('orders');
    session.canvas.getState().selectNodes(['api']);
    controller.openExternal('https://example.com');
    port.write({ leftPanelCollapsed: true, rightPanelCollapsed: false, showStatusBar: true, sidebarWidth: 'standard', statusBarDensity: 'comfortable', toolbarButtonSize: 36, nodeTextScale: 1 }, {});
    controller.fitView();
    expect(controller.reveal('main:web')).toBe(false);
    controller.update(props(handed(shop())));
    await settle();
    expect(events).toHaveLength(sent);
    expect(command).not.toHaveBeenCalled();
    expect(fitView).not.toHaveBeenCalled();
  });
});

describe('changeNotes', () => {
  const notes = () => [
    { address: 'main:web', why: 'The entry point moved.' },
    { address: 'main:db', why: 'A new index.' },
  ];

  it('hands changeNotes to the session at open', async () => {
    await controller.open(props(handed(shop()), { changeNotes: notes() }));
    expect(diff().changeNotes).toEqual(notes());
  });

  it('hands new notes on update, and nothing for an equal copy', async () => {
    await controller.open(props(handed(shop()), { changeNotes: notes() }));
    const spy = vi.spyOn(diff(), 'setChangeNotes');
    controller.update(props(handed(shop()), { changeNotes: notes() }));
    expect(spy).not.toHaveBeenCalled();
    const next = [{ address: 'main:db', why: 'Dropped.' }];
    controller.update(props(handed(shop()), { changeNotes: next }));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(diff().changeNotes).toEqual(next);
    controller.update(props(handed(shop()), { changeNotes: [{ ...next[0]! }] }));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('treats missing notes as none', async () => {
    await controller.open(props(handed(shop()), { changeNotes: notes() }));
    expect(diff().changeNotes).toEqual(notes());
    controller.update(props(handed(shop())));
    expect(diff().changeNotes).toEqual([]);
  });
});
