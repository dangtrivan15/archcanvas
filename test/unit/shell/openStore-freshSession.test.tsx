import { describe, it, expect, beforeEach, afterEach, vi, onTestFinished } from 'vitest';
import { act, screen } from '@testing-library/react';
import type { Session } from '@/session';
import { currentSession, replaceSession, subscribeCurrentSession } from '@/shell/currentSession';
import {
  useOpenStore,
  setFilePicker,
  setLocalStorage,
  setSnapshotStore,
  COPY_GONE_TEXT,
  COPY_NO_SPACE_TEXT,
} from '@/shell/openStore';
import { createSnapshotStore, memorySnapshotRoot, selectProjectFiles, type CopyMeta, type MetaStore, type SnapshotStore } from '@/shell/snapshot';
import { getHandle, requestHandlePermission } from '@/platform/handleStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, NOT_A_PROJECT_TEXT } from '@/platform/projectSource';
import { ViewOnlyError } from '@/platform/readOnlyFileSystem';
import type { GatedFileSystem } from '@/platform/writeGate';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { App } from '@/App';
import { renderInShell } from '../../helpers/session';
import { pick } from '../../shell/snapshot/pickedFiles';

// Every open the shell makes starts a fresh website session at the moment it hands the project over: a page
// failure before that keeps the session on screen, a failure after it lands on the start screen in a fresh one.

vi.mock('@/platform/handleStore', () => ({
  getHandle: vi.fn(),
  requestHandlePermission: vi.fn(),
  storeHandle: vi.fn().mockResolvedValue(undefined),
  removeHandle: vi.fn().mockResolvedValue(undefined),
}));

const yaml = (data: object) => serializeCanvas(data as never);
const MAIN = (name: string) =>
  yaml({
    apiVersion: 'archcanvas/v1',
    project: { name },
    nodes: [{ id: 'api', type: 'compute/service' }, { id: 'orders', ref: 'orders.yaml' }],
  });
const ORDERS = yaml({ id: 'orders', type: 'compute/service', nodes: [{ id: 'queue', type: 'messaging/message-queue' }] });

/** A writable folder: `api` and the subsystem `orders`, which holds `queue`, on its root. */
function shopFolder(name = 'Shop'): InMemoryFileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed({ 'archcanvas/main.yaml': MAIN(name), 'archcanvas/orders.yaml': ORDERS });
  return fs;
}

/** The same project, as a folder picked to copy. */
const shopPick = () => pick({ 'shop/archcanvas/main.yaml': MAIN('Shop'), 'shop/archcanvas/orders.yaml': ORDERS });

/** A folder whose main.yaml can't be parsed: it opens, and its load fails. */
function brokenFolder(): InMemoryFileSystem {
  const fs = new InMemoryFileSystem('Broken');
  fs.seed({ 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nnodes: [oops' });
  return fs;
}

function mockStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    get length() { return store.size; },
    key: (index: number) => [...store.keys()][index] ?? null,
  };
}

let records: Map<string, CopyMeta>;
let root: InMemoryFileSystem;
const meta: MetaStore = {
  get: async (id) => records.get(id),
  put: async (m) => void records.set(m.id, { ...m }),
  delete: async (id) => void records.delete(id),
  list: async () => [...records.values()],
};
const offline = (() => Promise.reject(new Error('no network in this test'))) as typeof fetch;
const snapshotsWith = (m: MetaStore): SnapshotStore =>
  createSnapshotStore({ root: async () => memorySnapshotRoot(root), meta: m, ensure: { fetch: offline, tokenFor: async () => undefined } });

beforeEach(() => {
  replaceSession();
  useOpenStore.setState({ recentProjects: [], error: null, errorCard: false, pendingReplace: null });
  setLocalStorage(mockStorage());
  setFilePicker(null);
  records = new Map();
  root = new InMemoryFileSystem('origin');
  setSnapshotStore(snapshotsWith(meta));
  vi.mocked(getHandle).mockReset();
  vi.mocked(requestHandlePermission).mockReset();
});

afterEach(() => {
  currentSession().dispose();
  setSnapshotStore(null);
  setLocalStorage(null);
  setFilePicker(null);
  vi.restoreAllMocks();
});

/** Each session a swap makes from now until the test ends, in order. */
function recordSwaps(): Session[] {
  const made: Session[] = [];
  onTestFinished(subscribeCurrentSession((session) => made.push(session)));
  return made;
}

const recentNames = () => useOpenStore.getState().recentProjects.map((r) => r.name);

/** Opens the shop folder through the shell, and returns the session it is open in. */
async function openShop(name = 'Shop'): Promise<Session> {
  await useOpenStore.getState().openPickedFolder(memorySource(shopFolder(name)));
  const session = currentSession();
  expect(session.file.getState().status).toBe('loaded');
  return session;
}

/** Opens an empty folder through the shell: the wizard's session. */
async function openEmpty(fs = new InMemoryFileSystem('Fresh')): Promise<Session> {
  await useOpenStore.getState().openPickedFolder(memorySource(fs));
  const session = currentSession();
  expect(session.file.getState().status).toBe('needs_onboarding');
  return session;
}

describe('an open swaps the website session', () => {
  it('openPickedFolder opens in a new session and disposes the one before', async () => {
    const before = currentSession();
    const fs = shopFolder();

    await useOpenStore.getState().openPickedFolder(memorySource(fs));

    const after = currentSession();
    expect(after).not.toBe(before);
    expect(after.file.getState().status).toBe('loaded');
    expect((after.file.getState().fs as GatedFileSystem).inner).toBe(fs);
    expect(before.disposed).toBe(true);
    expect(recentNames()).toEqual(['Shop']);
  });

  it('reopenFolder opens in a new session, disposes the one before, and adds no Recent entry', async () => {
    const before = currentSession();
    useOpenStore.setState({ error: 'stale', errorCard: true });

    await useOpenStore.getState().reopenFolder(memorySource(shopFolder()));

    const after = currentSession();
    expect(after).not.toBe(before);
    expect(after.file.getState().status).toBe('loaded');
    expect(before.disposed).toBe(true);
    expect(recentNames()).toEqual([]);
    expect(useOpenStore.getState()).toMatchObject({ error: null, errorCard: false });
  });

  it('openCopy, through pickCopy, opens the copy in a new session and disposes the one before', async () => {
    const before = await openShop('Folder');

    await useOpenStore.getState().pickCopy(shopPick());

    const after = currentSession();
    expect(after).not.toBe(before);
    expect(after.file.getState().status).toBe('loaded');
    expect(after.file.getState().source?.kind).toBe('snapshot');
    expect(before.disposed).toBe(true);
  });

  it("resolveReplace('replace') opens the refreshed copy in a new session; the prompt itself swaps nothing", async () => {
    await useOpenStore.getState().pickCopy(shopPick());
    const first = currentSession();
    await useOpenStore.getState().pickCopy(shopPick());
    expect(useOpenStore.getState().pendingReplace?.name).toBe('Shop');
    expect(currentSession()).toBe(first);

    await useOpenStore.getState().resolveReplace('replace');

    const after = currentSession();
    expect(after).not.toBe(first);
    expect(after.file.getState().status).toBe('loaded');
    expect(first.disposed).toBe(true);
  });

  it('cancelOnboarding goes to the start screen in a new session and disposes the wizard\'s', async () => {
    const wizard = await openEmpty();

    useOpenStore.getState().cancelOnboarding();

    const after = currentSession();
    expect(after).not.toBe(wizard);
    expect(after.file.getState()).toMatchObject({ status: 'idle', fs: null, source: null, project: null });
    expect(wizard.disposed).toBe(true);
  });
});

describe('what keeps the session', () => {
  it('completeOnboarding continues the wizard\'s session (R2)', async () => {
    const fs = new InMemoryFileSystem('Fresh');
    const wizard = await openEmpty(fs);
    const swaps = recordSwaps();

    await useOpenStore.getState().completeOnboarding('blank');

    expect(currentSession()).toBe(wizard);
    expect(swaps).toEqual([]);
    expect(wizard.disposed).toBe(false);
    expect(wizard.file.getState().status).toBe('loaded');
    expect(await fs.exists('archcanvas/main.yaml')).toBe(true);
    expect(recentNames()).toEqual(['Fresh']);
  });

  describe('a page failure before the swap: the project stays open where it was', () => {
    /** The session on screen, dived into `orders`, and the swaps from now on. */
    async function onScreen(open: () => Promise<Session>): Promise<{ s0: Session; swaps: Session[] }> {
      const s0 = await open();
      s0.navigation.getState().diveIn('orders');
      expect(s0.navigation.getState().currentCanvasId).toBe('orders');
      return { s0, swaps: recordSwaps() };
    }

    function expectKept(s0: Session, swaps: Session[]) {
      expect(swaps).toEqual([]);
      expect(currentSession()).toBe(s0);
      expect(s0.disposed).toBe(false);
      expect(s0.file.getState().status).toBe('loaded');
      expect(s0.navigation.getState().currentCanvasId).toBe('orders');
    }

    it('the picker throws', async () => {
      const { s0, swaps } = await onScreen(() => openShop());
      setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('Storage is full.')) });

      await useOpenStore.getState().open();

      expect(useOpenStore.getState().error).toBe("Couldn't open the folder: Storage is full.");
      expectKept(s0, swaps);
    });

    it('the Replace prompt is cancelled', async () => {
      const { s0, swaps } = await onScreen(async () => {
        await useOpenStore.getState().pickCopy(shopPick());
        return currentSession();
      });
      await useOpenStore.getState().pickCopy(shopPick());
      expect(useOpenStore.getState().pendingReplace?.name).toBe('Shop');

      await useOpenStore.getState().resolveReplace('cancel');

      expect(useOpenStore.getState().pendingReplace).toBeNull();
      expectKept(s0, swaps);
    });

    it('the copy fails', async () => {
      const { s0, swaps } = await onScreen(() => openShop());
      const full = () => Promise.reject(Object.assign(new Error('full'), { name: 'QuotaExceededError' }));
      setSnapshotStore(snapshotsWith({ ...meta, put: full }));

      await useOpenStore.getState().pickCopy(shopPick());

      expect(useOpenStore.getState()).toMatchObject({ error: COPY_NO_SPACE_TEXT, errorCard: false });
      expectKept(s0, swaps);
    });

    it('the copy is gone', async () => {
      const { s0, swaps } = await onScreen(() => openShop());

      await useOpenStore.getState().openCopy('missing-id');

      expect(useOpenStore.getState().error).toBe(COPY_GONE_TEXT);
      expectKept(s0, swaps);
    });

    it('Open Recent is denied permission', async () => {
      const { s0, swaps } = await onScreen(() => openShop());
      vi.mocked(getHandle).mockResolvedValue({} as never);
      vi.mocked(requestHandlePermission).mockResolvedValue('denied');

      await useOpenStore.getState().openRecent('/recent');

      expect(useOpenStore.getState().error).toBe('Permission denied. Please try again.');
      expectKept(s0, swaps);
    });
  });
});

describe('a project opens on a clean slate', () => {
  /** Puts `session` (the shop, loaded) where an open must not carry it: in `orders`, `queue` selected, an undo entry, the pan tool. */
  function leaveTraces(session: Session) {
    session.navigation.getState().diveIn('orders');
    session.graph.getState().addNode('orders', { id: 'cache', type: 'data/cache' });
    session.canvas.getState().selectNodes(['queue']);
    session.tool.getState().setMode('pan');
    expectTraces(session);
  }

  /** The positive controls: what leaveTraces left is there. */
  function expectTraces(session: Session) {
    expect(session.navigation.getState().currentCanvasId).toBe('orders');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['queue']);
    expect(session.history.getState().canUndo).toBe(true);
    expect(session.tool.getState().mode).toBe('pan');
  }

  function expectCleanSlate(session: Session) {
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(session.history.getState().canUndo).toBe(false);
    expect(session.tool.getState().mode).toBe('select');
  }

  it('openCopy over a writable project that was dived into, selected, edited and panned', async () => {
    const before = await openShop('Folder');
    leaveTraces(before);
    const selection = await selectProjectFiles(shopPick());
    if (!selection.ok) throw new Error(selection.reason);
    const copy = await snapshotsWith(meta).create(selection);

    await useOpenStore.getState().openCopy(copy.id);

    const after = currentSession();
    expect(after).not.toBe(before);
    expect(after.file.getState().status).toBe('loaded');
    expectCleanSlate(after);
    expect(before.disposed).toBe(true);
  });

  it('cancelOnboarding, then opening again', async () => {
    const before = await openShop('Folder');
    leaveTraces(before);
    // An empty folder opened in that same session, as it was before each open had its own: the traces stay.
    await before.file.getState().openProject(memorySource(new InMemoryFileSystem('Fresh')));
    expect(before.file.getState().status).toBe('needs_onboarding');
    expectTraces(before);

    useOpenStore.getState().cancelOnboarding();
    const startScreen = currentSession();
    expect(startScreen).not.toBe(before);
    expectCleanSlate(startScreen);

    await useOpenStore.getState().openPickedFolder(memorySource(shopFolder()));
    const after = currentSession();
    expect(after).not.toBe(startScreen);
    expect(after.file.getState().status).toBe('loaded');
    expectCleanSlate(after);
    expect(before.disposed).toBe(true);
    expect(startScreen.disposed).toBe(true);
  });
});

describe('a failure that lands on the start screen does so in a fresh session (R3)', () => {
  function expectStartScreenWith(message: string, session: Session) {
    expect(currentSession()).toBe(session);
    expect(session.disposed).toBe(false);
    expect(session.file.getState()).toMatchObject({ status: 'idle', fs: null, source: null, error: null });
    expect(useOpenStore.getState()).toMatchObject({ error: message, errorCard: true });
    expect(recentNames()).toEqual([]);
  }

  it('a load that fails after the swap', async () => {
    const before = currentSession();
    const swaps = recordSwaps();

    await useOpenStore.getState().openPickedFolder(memorySource(brokenFolder()));

    expect(swaps).toHaveLength(2);
    const [failed, fresh] = swaps;
    expect(failed).not.toBe(before);
    expect(failed.file.getState().status).toBe('error');
    const message = failed.file.getState().error!;
    expect(message).toBeTruthy();
    expectStartScreenWith(message, fresh);
    expect(failed.disposed).toBe(true);
    expect(before.disposed).toBe(true);
  });

  it('a main.yaml that is not ours, found at completion', async () => {
    const fs = new InMemoryFileSystem('Fresh');
    const wizard = await openEmpty(fs);
    const other = 'name: someone else\n';
    fs.seed({ 'archcanvas/main.yaml': other });
    const swaps = recordSwaps();

    await useOpenStore.getState().completeOnboarding('blank');

    expect(swaps).toHaveLength(1);
    expectStartScreenWith(NOT_A_PROJECT_TEXT, swaps[0]);
    expect(wizard.disposed).toBe(true);
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(other);
  });

  it('a load that fails at completion', async () => {
    const fs = new InMemoryFileSystem('Fresh');
    const wizard = await openEmpty(fs);
    vi.spyOn(fs, 'readFile').mockRejectedValue(new Error('Disk gone.'));
    const swaps = recordSwaps();

    await useOpenStore.getState().completeOnboarding('blank');

    expect(swaps).toHaveLength(1);
    expect(wizard.file.getState().status).toBe('error');
    expectStartScreenWith(wizard.file.getState().error!, swaps[0]);
    expect(useOpenStore.getState().error).toContain('Disk gone.');
    expect(wizard.disposed).toBe(true);
  });

  it('the app shows the start screen\'s card: "Failed to load project" and the message', async () => {
    renderInShell(<App />);
    expect(screen.queryByRole('alert')).toBeNull();

    await act(() => useOpenStore.getState().openPickedFolder(memorySource(brokenFolder())));

    const message = useOpenStore.getState().error!;
    expect(message).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Failed to load project');
    expect(alert).toHaveTextContent(message);
    expect(screen.queryByText('Loading project...')).toBeNull();
  });
});

describe('an open that another open has replaced (R6)', () => {
  it('adds no Recent entry once it finishes, leaves the newer session current, and its session refuses writes', async () => {
    const a = shopFolder('A');
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const exists = a.exists.bind(a);
    vi.spyOn(a, 'exists').mockImplementation(async (p) => {
      await held;
      return exists(p);
    });

    const openingA = useOpenStore.getState().openPickedFolder(memorySource(a));
    const sessionA = currentSession();
    await useOpenStore.getState().openPickedFolder(memorySource(shopFolder('B')));
    const sessionB = currentSession();
    expect(sessionB).not.toBe(sessionA);
    expect(sessionB.file.getState().status).toBe('loaded');
    expect(recentNames()).toEqual(['B']);

    release();
    await openingA;

    expect(sessionA.file.getState().status).toBe('loaded');
    expect(currentSession()).toBe(sessionB);
    expect(recentNames()).toEqual(['B']);
    const gateA = sessionA.file.getState().fs as GatedFileSystem;
    expect(gateA.inner).toBe(a);
    await expect(gateA.writeFile('archcanvas/late.yaml', '')).rejects.toBeInstanceOf(ViewOnlyError);
    expect(await a.exists('archcanvas/late.yaml')).toBe(false);
  });
});

describe('the page error follows the current session (R10)', () => {
  it("the new session's load starting clears it; the old session's counters no longer do", async () => {
    const old = currentSession();
    useOpenStore.setState({ error: 'stale', errorCard: true });
    old.file.setState({ errorsCleared: old.file.getState().errorsCleared + 1 });
    // Positive control: the store watches the session it was built on.
    expect(useOpenStore.getState()).toMatchObject({ error: null, errorCard: false });

    const next = replaceSession();
    useOpenStore.setState({ error: 'stale', errorCard: true });
    const loading = next.file.getState().openProject(memorySource(shopFolder()));
    expect(next.file.getState().status).toBe('loading');
    expect(useOpenStore.getState()).toMatchObject({ error: null, errorCard: false });
    await loading;

    useOpenStore.setState({ error: 'stale', errorCard: true });
    old.file.setState({ errorsCleared: old.file.getState().errorsCleared + 1, errorsRaised: old.file.getState().errorsRaised + 1 });
    expect(useOpenStore.getState()).toMatchObject({ error: 'stale', errorCard: true });
  });
});
