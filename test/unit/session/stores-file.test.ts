import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { stringify } from 'yaml';
import { createSession, defaultSession, type Session } from '@/session';
import { useFileStore } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';

const sessions: Session[] = [];
function make(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
});

const MAIN = 'archcanvas/main.yaml';

/** An in-memory project named `name`, counting the files written to it. */
function project(name: string): InMemoryFileSystem & { writes: string[] } {
  const fs = new InMemoryFileSystem(name) as InMemoryFileSystem & { writes: string[] };
  fs.writes = [];
  fs.seed({
    [MAIN]: stringify({ apiVersion: 'archcanvas/v1', project: { name }, nodes: [{ id: 'seed', type: 'compute/service' }] }),
  });
  const write = fs.writeFile.bind(fs);
  fs.writeFile = async (path: string, content: string) => {
    fs.writes.push(path);
    return write(path, content);
  };
  return fs;
}

describe('file store', () => {
  it('two sessions open two projects independently', async () => {
    const a = make();
    const b = make();

    await a.file.getState().openProject(memorySource(project('Alpha')));
    expect(b.file.getState().status).toBe('idle');
    await b.file.getState().openProject(memorySource(project('Beta')));

    expect(a.file.getState().project!.root.data.project?.name).toBe('Alpha');
    expect(b.file.getState().project!.root.data.project?.name).toBe('Beta');

    a.file.getState().markDirty(ROOT_CANVAS_KEY);
    expect([...a.file.getState().dirtyCanvases]).toEqual([ROOT_CANVAS_KEY]);
    expect(b.file.getState().dirtyCanvases.size).toBe(0);

    b.file.getState().cancelOnboarding();
    expect(b.file.getState().status).toBe('idle');
    expect(a.file.getState().status).toBe('loaded');
  });

  it('save writes only its own session\'s fs', async () => {
    const fsA = project('Alpha');
    const fsB = project('Beta');
    const a = make();
    const b = make();
    await a.file.getState().openProject(memorySource(fsA));
    await b.file.getState().openProject(memorySource(fsB));

    a.file.getState().markDirty(ROOT_CANVAS_KEY);
    await a.file.getState().save();

    // The registry (still page-wide here) may write its lockfile when a project opens; canvases are what a save writes.
    const canvasWrites = (fs: { writes: string[] }) => fs.writes.filter((p) => p === MAIN);
    expect(canvasWrites(fsA)).toEqual([MAIN]);
    expect(canvasWrites(fsB)).toEqual([]);
    expect(a.file.getState().dirtyCanvases.size).toBe(0);
  });

  it('opening in one session resets only that session', async () => {
    const a = make();
    const b = make();
    for (const s of [a, b]) {
      s.placement.setState({ results: new Map([['c', new Map()]]) } as never);
      s.base.setState({ status: 'ready' });
    }

    await a.file.getState().openProject(memorySource(project('Alpha')));

    expect(a.base.getState().status).toBe('idle');
    expect(a.placement.getState().results.size).toBe(0);
    expect(b.base.getState().status).toBe('ready');
    expect(b.placement.getState().results.size).toBe(1);
  });

  it('opening in A leaves B\'s project and history intact', async () => {
    const a = make();
    const b = make();
    await b.file.getState().openProject(memorySource(project('Beta')));
    b.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
    const before = b.file.getState().project;

    await a.file.getState().openProject(memorySource(project('Alpha')));

    expect(b.file.getState().project).toBe(before);
    expect(b.history.getState().canUndo).toBe(true);
    expect(a.history.getState().canUndo).toBe(false);
  });

  it('keeps the module hook bound to the default session', () => {
    expect(useFileStore.getState()).toBe(defaultSession().file.getState());
  });
});
