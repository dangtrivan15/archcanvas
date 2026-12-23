import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ownPins, updatePinnedProject, viewBaseOnGitHub } from '@/lib/baseCommands';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';
import { usePinActionStore } from '@/store/pinActionStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { openDB, STORE_NAME } from '@/platform/handleStore';
import { fakeGitHub } from '../../helpers/fakeGitHub';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { memorySource, snapshotSource } from '@/platform/projectSource';
import { NEEDS_CONNECTION, useConnectivityStore } from '@/store/connectivityStore';

const OLD = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FILES = { 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject:\n  name: Core\n' };
const MAIN = 'archcanvas/main.yaml';

const mainText = (rev: string) =>
  `apiVersion: archcanvas/v1\nextends: core\nprojects:\n  core:\n    git: https://github.com/fixtures/core\n    rev: ${rev}\n`;

async function open(rev: string, dirty = false) {
  const fs = new InMemoryFileSystem('app');
  await fs.writeFile(MAIN, mainText(rev));
  const data = { apiVersion: 'v1', extends: 'core', projects: { core: { git: 'https://github.com/fixtures/core', rev } } };
  const root = { filePath: MAIN, data };
  useFileStore.setState({
    fs,
    error: null,
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map(), errors: [], extends: 'core' },
    dirtyCanvases: new Set(dirty ? [ROOT_CANVAS_KEY] : []),
  } as never);
  return fs;
}

/** The open project becomes a view-only copy of `fs`: the session's source says so. */
function viewOnly(fs: InMemoryFileSystem) {
  const copy = snapshotSource(fs, 'app', 'copied just now');
  useFileStore.setState({ source: copy, fs: copy.fs } as never);
}

describe('base commands', () => {
  const applyBatch = vi.fn(async () => {});
  const realApply = useDiskSyncStore.getState().applyBatch;

  beforeEach(() => {
    applyBatch.mockClear();
    useDiskSyncStore.setState({ applyBatch } as never);
    const fake = fakeGitHub([{ owner: 'fixtures', repo: 'core', branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: FILES } }]);
    vi.stubGlobal('fetch', fake.fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useDiskSyncStore.setState({ applyBatch: realApply } as never);
    useFileStore.setState({ dirtyCanvases: new Set(), error: null, source: null });
    usePinActionStore.getState().dismiss();
  });

  it('ownPins lists the git entries of the opened main.yaml', async () => {
    await open(OLD);
    expect(ownPins().map((p) => p.name)).toEqual(['core']);
  });

  it('ownPins skips entries that are not git pins', async () => {
    await open(OLD);
    const root = useFileStore.getState().project!.root;
    (root.data as { projects: Record<string, unknown> }).projects.legacy = { path: 'x' };
    expect(ownPins().map((p) => p.name)).toEqual(['core']);
  });

  it('Update writes the new rev and hands the new text to the disk sync so the base reloads', async () => {
    const fs = await open(OLD);
    await updatePinnedProject('core');
    const text = await fs.readFile(MAIN);
    expect(text).toBe(mainText(HEAD));
    expect(applyBatch).toHaveBeenCalledWith([{ path: MAIN, content: text }], fs);
    expect(usePinActionStore.getState().error).toBeNull();
  });

  it('Update refuses in a view-only project, writes nothing and makes no request', async () => {
    const fs = await open(OLD);
    viewOnly(fs);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await updatePinnedProject('core');
    expect(usePinActionStore.getState().error).toBe(VIEW_ONLY_TEXT);
    expect(await fs.readFile(MAIN)).toBe(mainText(OLD));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(applyBatch).not.toHaveBeenCalled();
  });

  it('Update offline says it needs a connection, writes nothing and makes no request', async () => {
    const fs = await open(OLD);
    useConnectivityStore.setState({ online: false });
    try {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      await updatePinnedProject('core');
      expect(usePinActionStore.getState().error).toBe(NEEDS_CONNECTION);
      expect(await fs.readFile(MAIN)).toBe(mainText(OLD));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(applyBatch).not.toHaveBeenCalled();
    } finally {
      useConnectivityStore.setState({ online: true });
    }
  });

  it('Update offline in a view-only project says view only: coming back online would not help', async () => {
    const fs = await open(OLD);
    viewOnly(fs);
    useConnectivityStore.setState({ online: false });
    try {
      await updatePinnedProject('core');
      expect(usePinActionStore.getState().error).toBe(VIEW_ONLY_TEXT);
    } finally {
      useConnectivityStore.setState({ online: true });
    }
  });

  it('Update at the head only loads the base again', async () => {
    await open(HEAD);
    const load = vi.fn(async () => {});
    vi.spyOn(useBaseStore, 'getState').mockReturnValue({ load } as never);
    await updatePinnedProject('core');
    expect(applyBatch).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalled();
  });

  it('Update is refused while main.yaml has unsaved edits, and writes nothing', async () => {
    const fs = await open(OLD, true);
    await updatePinnedProject('core');
    expect(usePinActionStore.getState().error).toBe('Save your changes first: Update writes main.yaml on disk.');
    expect(await fs.readFile(MAIN)).toBe(mainText(OLD));
    expect(applyBatch).not.toHaveBeenCalled();
  });

  it('an unsaved edit in another canvas blocks Update too, and writes nothing', async () => {
    const fs = await open(OLD);
    useFileStore.setState({ dirtyCanvases: new Set(['subsystem-a']) });
    await updatePinnedProject('core');
    expect(usePinActionStore.getState().error).toBe('Save your changes first: Update writes main.yaml on disk.');
    expect(await fs.readFile(MAIN)).toBe(mainText(OLD));
    expect(applyBatch).not.toHaveBeenCalled();
  });

  it('an edit made while Update runs aborts it with the save message, and writes nothing', async () => {
    const fs = await open(OLD);
    const fake = fakeGitHub([{ owner: 'fixtures', repo: 'core', branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: FILES } }]);
    // The user edits a canvas while the newest commit is being asked for.
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).includes('/commits/')) {
        useFileStore.setState({ dirtyCanvases: new Set([ROOT_CANVAS_KEY]) });
      }
      return fake.fetch(input, init);
    });
    await updatePinnedProject('core');
    expect(usePinActionStore.getState().error).toBe('Save your changes first: Update writes main.yaml on disk.');
    expect(await fs.readFile(MAIN)).toBe(mainText(OLD));
    expect(applyBatch).not.toHaveBeenCalled();
    expect(fake.requests.some((r) => r.includes('raw.githubusercontent.com'))).toBe(false);
  });

  it('Update downloads the new commit once, through the base store', async () => {
    useDiskSyncStore.setState({ applyBatch: realApply } as never);
    const fake = fakeGitHub([{ owner: 'fixtures', repo: 'core', branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: FILES } }]);
    vi.stubGlobal('fetch', fake.fetch);
    const fs = new InMemoryFileSystem('app');
    await fs.writeFile(MAIN, mainText(OLD));
    try {
      await useFileStore.getState().openProject(memorySource(fs));
      await vi.waitFor(() => expect(useBaseStore.getState().status).toBe('ready'));
      const version = useBaseStore.getState().version;
      const downloading: boolean[] = [];
      const stop = useBaseStore.subscribe((s) => downloading.push(s.downloading));

      await updatePinnedProject('core');
      await vi.waitFor(() => expect(useBaseStore.getState().version).toBeGreaterThan(version));
      stop();

      expect(useBaseStore.getState().status).toBe('ready');
      expect(await fs.readFile(MAIN)).toBe(mainText(HEAD));
      const headDownloads = fake.requests.filter((r) => r.startsWith(`GET https://raw.githubusercontent.com/fixtures/core/${HEAD}/`));
      expect(headDownloads).toEqual([`GET https://raw.githubusercontent.com/fixtures/core/${HEAD}/archcanvas/main.yaml`]);
      expect(downloading).toContain(true);
      expect(usePinActionStore.getState().error).toBeNull();
    } finally {
      useBaseStore.getState().reset();
      useFileStore.setState({ project: null, fs: null, status: 'idle', extendsBase: undefined } as never);
    }
  });

  it('a later successful Update clears the earlier failure', async () => {
    await open(OLD);
    await updatePinnedProject('missing');
    expect(usePinActionStore.getState().error).not.toBeNull();
    await updatePinnedProject('core');
    expect(usePinActionStore.getState().error).toBeNull();
  });

  it('an Update failure is kept for the status bar', async () => {
    await open(OLD);
    await updatePinnedProject('missing');
    expect(usePinActionStore.getState().error).toContain("'missing' is not declared");
    expect(applyBatch).not.toHaveBeenCalled();
  });

  it('View on GitHub opens the pinned tree in a new tab without an opener', async () => {
    await open(OLD);
    const spy = vi.spyOn(window, 'open').mockReturnValue(null);
    viewBaseOnGitHub();
    expect(spy).toHaveBeenCalledWith(`https://github.com/fixtures/core/tree/${OLD}`, '_blank', 'noopener');
  });

  it('Update of a private pin says to run archcanvas update, and sends no token', async () => {
    // A token v0.26.0 saved, which GitHub would accept: the web app must not send it.
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put('tok', 'github-token:fixtures');
      tx.oncomplete = () => resolve();
    });
    db.close();
    const fake = fakeGitHub(
      [{ owner: 'fixtures', repo: 'core', private: true, branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: FILES } }],
      { tokens: { tok: ['fixtures'] } },
    );
    vi.stubGlobal('fetch', fake.fetch);
    const fs = await open(OLD);
    await updatePinnedProject('core');
    const error = usePinActionStore.getState().error ?? '';
    expect(error).toContain('https://github.com/fixtures/core is private, or does not exist');
    expect(error).toContain("If it's private, run archcanvas update core in this project's folder");
    expect(await fs.readFile(MAIN)).toBe(mainText(OLD));
    expect(applyBatch).not.toHaveBeenCalled();
  });

  it('Update under a rate limit offers the CLI too', async () => {
    const fake = fakeGitHub([{ owner: 'fixtures', repo: 'core', branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: FILES } }], { rateLimited: true });
    vi.stubGlobal('fetch', fake.fetch);
    await open(OLD);
    await updatePinnedProject('core');
    expect(usePinActionStore.getState().error).toMatch(/rate limit reached; try again after (\d\d:\d\d|later); or, with your gh login or GH_TOKEN, run archcanvas update core in this project's folder$/);
  });
});
