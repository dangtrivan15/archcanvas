import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { forgetGitHubToken, ownPins, updatePinnedProject, viewBaseOnGitHub } from '@/lib/baseCommands';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';
import { usePinActionStore } from '@/store/pinActionStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { getToken, setToken } from '@/platform/githubTokens';
import { fakeGitHub } from '../../helpers/fakeGitHub';

const OLD = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FILES = { '.archcanvas/main.yaml': 'project:\n  name: Core\n' };
const MAIN = '.archcanvas/main.yaml';

const mainText = (rev: string) =>
  `apiVersion: v1\nextends: core\nprojects:\n  core:\n    git: https://github.com/fixtures/core\n    rev: ${rev}\n`;

async function open(rev: string, dirty = false) {
  const fs = new InMemoryFileSystem('app');
  await fs.writeFile(MAIN, mainText(rev));
  const data = { apiVersion: 'v1', extends: 'core', projects: { core: { git: 'https://github.com/fixtures/core', rev } } };
  const root = { filePath: MAIN, data, doc: undefined };
  useFileStore.setState({
    fs,
    error: null,
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map(), errors: [], extends: 'core' },
    dirtyCanvases: new Set(dirty ? [ROOT_CANVAS_KEY] : []),
  } as never);
  return fs;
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
    useFileStore.setState({ dirtyCanvases: new Set(), error: null });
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

  it('forgetGitHubToken deletes the stored token', async () => {
    await setToken('fixtures', 'tok');
    await forgetGitHubToken('fixtures');
    expect(await getToken('fixtures')).toBeUndefined();
  });
});
