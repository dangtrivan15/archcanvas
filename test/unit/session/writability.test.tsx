import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createSession, defaultSession, SessionProvider, type Session } from '@/session';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource, VIEW_ONLY_TEXT, type ProjectSource } from '@/platform/projectSource';
import type { GatedFileSystem } from '@/platform/writeGate';
import { useProjectWritable } from '@/store/editGate';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';

const MAIN = 'archcanvas/main.yaml';
const LOCK = 'archcanvas/registry.lock.yaml';
const TYPE = 'archcanvas/nodedefs/widget.yaml';

const sessions: Session[] = [];
function make(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
  vi.restoreAllMocks();
});

const WIDGET = `
kind: NodeDef
apiVersion: v1
metadata:
  name: widget
  namespace: custom
  version: "1.0.0"
  displayName: Widget
  description: A type of the project's own
  icon: Box
  shape: rectangle
spec:
  ports: []
`;

/** A project folder in memory that lists every write that reaches it, and can hold one read until released. */
class Folder extends InMemoryFileSystem {
  readonly writes: string[] = [];
  private holding: { path: string; reached: () => void; wait: Promise<void> } | null = null;

  constructor(name: string) {
    super(name);
    this.seed({
      [MAIN]: serializeCanvas({
        apiVersion: 'archcanvas/v1',
        project: { name },
        nodes: [{ id: 'svc', type: 'compute/service' }],
      } as never),
      [TYPE]: WIDGET,
    });
  }

  /** The next read of `path` waits until `release()`; `reached` settles when it starts. */
  hold(path: string) {
    let release!: () => void;
    let reached!: () => void;
    const reachedP = new Promise<void>((r) => (reached = r));
    const wait = new Promise<void>((r) => (release = r));
    this.holding = { path, reached, wait };
    return { reached: reachedP, release };
  }

  async readFile(path: string): Promise<string> {
    const held = this.holding;
    if (held && path === held.path) {
      this.holding = null;
      held.reached();
      await held.wait;
    }
    return super.readFile(path);
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.writes.push(`writeFile ${path}`);
    return super.writeFile(path, content);
  }

  async mkdir(path: string): Promise<void> {
    this.writes.push(`mkdir ${path}`);
    return super.mkdir(path);
  }

  async deleteFile(path: string): Promise<void> {
    this.writes.push(`deleteFile ${path}`);
    return super.deleteFile(path);
  }
}

const copyOf = (folder: Folder): ProjectSource => snapshotSource(folder, folder.getName(), 'copied just now');
const gateOf = (s: Session) => s.file.getState().fs as GatedFileSystem;
const issue = { code: 'file-unparseable' as const, severity: 'error' as const, file: 'x', message: 'bad' };

describe('the session write gate', () => {
  it('an open gives the session one gate over the source\'s files, held as fs, source.fs and the registry\'s project', async () => {
    const s = make();
    const folder = new Folder('Alpha');
    await s.file.getState().openProject(memorySource(folder));

    const { fs, source, status } = s.file.getState();
    expect(status).toBe('loaded');
    expect(fs).not.toBe(folder);
    expect(source!.fs).toBe(fs);
    expect((fs as GatedFileSystem).inner).toBe(folder);
    expect(s.types.getState().projectFs()).toBe(fs);
  });

  it('follows the session\'s current source: the same gate stops writing when the source stops, and writes again after', async () => {
    const s = make();
    const folder = new Folder('Alpha');
    await s.file.getState().openProject(memorySource(folder));
    const gate = gateOf(s);
    const writable = s.file.getState().source!;
    // The open's lockfile write lands before the load is signalled.
    await vi.waitFor(() => expect(s.types.getState().loaded).not.toBeNull());
    folder.writes.length = 0;

    s.file.setState({ source: { ...writable, capabilities: { ...writable.capabilities, write: false } } });
    expect(s.file.getState().fs).toBe(gate);
    await expect(gate.writeFile('archcanvas/x.yaml', 'x')).rejects.toThrow(VIEW_ONLY_TEXT);
    expect(folder.writes).toEqual([]);
    expect(gate.refused).toEqual(['writeFile archcanvas/x.yaml']);

    s.file.setState({ source: writable });
    await gate.writeFile('archcanvas/x.yaml', 'x');
    expect(folder.writes).toEqual(['writeFile archcanvas/x.yaml']);
    expect(await folder.readFile('archcanvas/x.yaml')).toBe('x');
  });

  it('a reload of the open project keeps its gate, so it reads as the same project', async () => {
    const s = make();
    const folder = new Folder('Alpha');
    await s.file.getState().openProject(memorySource(folder));
    const gate = gateOf(s);
    const loadTypes = vi.spyOn(s.types.getState(), 'initialize');

    folder.seed({
      [MAIN]: serializeCanvas({ apiVersion: 'archcanvas/v1', project: { name: 'Renamed' }, nodes: [] } as never),
    });
    // What the disk sync's reload calls, with the file system its watcher was started on.
    await s.file.getState().loadProject(gate);

    expect(s.file.getState().project!.root.data.project?.name).toBe('Renamed');
    expect(s.file.getState().fs).toBe(gate);
    expect(s.file.getState().source!.fs).toBe(gate);
    // A new project would load its types again.
    expect(loadTypes).not.toHaveBeenCalled();
  });

  it('opening the same files again keeps the gate, and never puts a gate around a gate', async () => {
    const s = make();
    const folder = new Folder('Alpha');
    const source = memorySource(folder);
    await s.file.getState().openProject(source);
    const gate = gateOf(s);

    await s.file.getState().openProject(source);
    expect(s.file.getState().fs).toBe(gate);

    await s.file.getState().openProject(s.file.getState().source!);
    expect(s.file.getState().fs).toBe(gate);
    expect(gate.inner).toBe(folder);
  });

  it('a writable project\'s first open writes its new lockfile: the gate answers for the source being opened', async () => {
    const s = make();
    const folder = new Folder('Alpha');
    await s.file.getState().openProject(memorySource(folder));

    await vi.waitFor(async () => expect(await folder.exists(LOCK)).toBe(true));
    expect(gateOf(s).refused).toEqual([]);
    expect(s.types.getState().loaded).toMatchObject({ fs: gateOf(s), writable: true });
  });

  it('a view-only copy\'s open is signalled view only, and nothing even tries to write', async () => {
    const s = make();
    const folder = new Folder('Copy');
    await s.file.getState().openProject(copyOf(folder));
    await new Promise((r) => setTimeout(r, 0));

    expect(s.file.getState().status).toBe('loaded');
    expect(s.types.getState().loaded).toMatchObject({ fs: gateOf(s), writable: false });
    expect(gateOf(s).refused).toEqual([]);
    expect(folder.writes).toEqual([]);
  });

  it('a writable project opened after a view-only copy is loaded as writable', async () => {
    const s = make();
    await s.file.getState().openProject(copyOf(new Folder('Copy')));
    const folder = new Folder('Beta');
    await s.file.getState().openProject(memorySource(folder));

    await vi.waitFor(async () => expect(await folder.exists(LOCK)).toBe(true));
    expect(s.types.getState().loaded).toMatchObject({ fs: gateOf(s), writable: true });
    expect(gateOf(s).refused).toEqual([]);
  });

  it('files whose open hasn\'t finished answer with the source being opened, while the session still shows the last one', async () => {
    const s = make();
    await s.file.getState().openProject(copyOf(new Folder('Copy')));
    const shown = gateOf(s);
    const folder = new Folder('Beta');
    const typeRead = folder.hold(TYPE);

    const opening = s.file.getState().openProject(memorySource(folder));
    await typeRead.reached;
    const pending = s.types.getState().projectFs()!;
    expect(pending).not.toBe(shown);
    expect((pending as GatedFileSystem).inner).toBe(folder);
    expect(s.canEdit(pending)).toEqual({ ok: true });
    expect(s.canEdit(shown)).toEqual({ ok: false, reason: 'project-view-only' });
    expect(s.canEdit()).toEqual({ ok: false, reason: 'project-view-only' });

    typeRead.release();
    await opening;
    expect(s.file.getState().fs).toBe(pending);
    expect(s.canEdit()).toEqual({ ok: true });
  });

  it('files another project has replaced keep the answer of the source they were opened with', async () => {
    const s = make();
    const writableFolder = new Folder('Alpha');
    await s.file.getState().openProject(memorySource(writableFolder));
    const writableGate = gateOf(s);
    await s.file.getState().openProject(copyOf(new Folder('Copy')));
    const copyGate = gateOf(s);
    await s.file.getState().openProject(memorySource(new Folder('Beta')));

    expect(s.canEdit(writableGate)).toEqual({ ok: true });
    await writableGate.writeFile('archcanvas/late.yaml', 'x');
    expect(await writableFolder.exists('archcanvas/late.yaml')).toBe(true);
    expect(s.canEdit(copyGate)).toEqual({ ok: false, reason: 'project-view-only' });
    await expect(copyGate.writeFile('archcanvas/late.yaml', 'x')).rejects.toThrow(VIEW_ONLY_TEXT);
  });

  it('the reverse: a writable open over a loaded view-only copy answers for the pending source until it is stored', async () => {
    const s = make();
    const folder = new Folder('Alpha');
    const shownFolder = new Folder('Copy');
    await s.file.getState().openProject(copyOf(shownFolder));
    const shown = gateOf(s);
    const typeRead = folder.hold(TYPE);

    const opening = s.file.getState().openProject(memorySource(folder));
    await typeRead.reached;
    const pending = s.types.getState().projectFs()!;
    expect(s.canEdit(pending)).toEqual({ ok: true });
    expect(s.canEdit(shown)).toEqual({ ok: false, reason: 'project-view-only' });
    expect(s.canEdit()).toEqual({ ok: false, reason: 'project-view-only' });
    typeRead.release();
    await opening;
    expect(s.canEdit(pending)).toEqual({ ok: true });
  });

  it('a view-only open over a loaded writable project: the pending files are refused while the shown ones still write', async () => {
    const s = make();
    const shownFolder = new Folder('Alpha');
    await s.file.getState().openProject(memorySource(shownFolder));
    const shown = gateOf(s);
    const folder = new Folder('Copy');
    const typeRead = folder.hold(TYPE);

    const opening = s.file.getState().openProject(copyOf(folder));
    await typeRead.reached;
    const pending = s.types.getState().projectFs()!;
    expect(pending).not.toBe(shown);
    expect(s.canEdit(pending)).toEqual({ ok: false, reason: 'project-view-only' });
    expect(s.canEdit(shown)).toEqual({ ok: true });
    expect(s.canEdit()).toEqual({ ok: true });
    typeRead.release();
    await opening;
    expect(s.canEdit()).toEqual({ ok: false, reason: 'project-view-only' });
  });

  it('a file system this session never opened answers as the open project does', async () => {
    const s = make();
    const stranger = new Folder('Stranger');
    expect(s.canEdit(stranger)).toEqual({ ok: true });
    await s.file.getState().openProject(copyOf(new Folder('Copy')));
    expect(s.canEdit(stranger)).toEqual({ ok: false, reason: 'project-view-only' });
  });

  it('two sessions save independently: the view-only one refuses, the writable one writes', async () => {
    const a = make();
    const b = make();
    const copy = new Folder('Copy');
    const beta = new Folder('Beta');
    await a.file.getState().openProject(copyOf(copy));
    await b.file.getState().openProject(memorySource(beta));
    await vi.waitFor(async () => expect(await beta.exists(LOCK)).toBe(true));
    copy.writes.length = 0;
    beta.writes.length = 0;
    for (const s of [a, b]) s.file.getState().markDirty(ROOT_CANVAS_KEY);

    // The default session is view-only for the test: a save that asked it, not its own session, would refuse B.
    const dflt = defaultSession().file;
    const before = dflt.getState().source;
    try {
      dflt.setState({ source: copyOf(new Folder('Other')) });
      await a.file.getState().save();
      // A asked its own session and tried nothing: no refused write, no error banner.
      expect(copy.writes).toEqual([]);
      expect(gateOf(a).refused).toEqual([]);
      expect(a.file.getState().error).toBeNull();
      await b.file.getState().save();
    } finally {
      dflt.setState({ source: before });
    }
    expect(beta.writes.length).toBeGreaterThan(0);
    expect(a.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
    expect(b.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
  });
});

describe('session.canEdit', () => {
  it('allows no project at all, and a writable one', async () => {
    const s = make();
    expect(s.canEdit()).toEqual({ ok: true });
    await s.file.getState().openProject(memorySource(new Folder('Alpha')));
    expect(s.canEdit()).toEqual({ ok: true });
    expect(s.canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: true });
  });

  it('refuses a view-only source with project-view-only', async () => {
    const s = make();
    await s.file.getState().openProject(copyOf(new Folder('Copy')));
    expect(s.canEdit()).toEqual({ ok: false, reason: 'project-view-only' });
    expect(s.canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: false, reason: 'project-view-only' });
  });

  it('refuses a canvas the disk sync holds unreadable with canvas-unreadable; the project and its other canvases stay editable', async () => {
    const s = make();
    await s.file.getState().openProject(memorySource(new Folder('Alpha')));
    s.diskSync.setState({ readOnly: new Map([[ROOT_CANVAS_KEY, issue]]) });

    expect(s.canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: false, reason: 'canvas-unreadable' });
    expect(s.canEdit('other')).toEqual({ ok: true });
    expect(s.canEdit()).toEqual({ ok: true });
  });

  it('gives the project reason first: an unreadable canvas is moot in a view-only project', async () => {
    const s = make();
    await s.file.getState().openProject(copyOf(new Folder('Copy')));
    s.diskSync.setState({ readOnly: new Map([[ROOT_CANVAS_KEY, issue]]) });
    expect(s.canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: false, reason: 'project-view-only' });
  });

  it('answers per session', async () => {
    const a = make();
    const b = make();
    await a.file.getState().openProject(copyOf(new Folder('Copy')));
    await b.file.getState().openProject(memorySource(new Folder('Beta')));
    b.diskSync.setState({ readOnly: new Map([[ROOT_CANVAS_KEY, issue]]) });

    expect(a.canEdit()).toEqual({ ok: false, reason: 'project-view-only' });
    expect(b.canEdit()).toEqual({ ok: true });
    expect(b.canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: false, reason: 'canvas-unreadable' });
    expect(a.canEdit('svc')).toEqual({ ok: false, reason: 'project-view-only' });
    expect(defaultSession().canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: true });
  });

  it('useProjectWritable answers for the session in context, and follows its source', async () => {
    const s = make();
    await s.file.getState().openProject(copyOf(new Folder('Copy')));
    const wrapper = ({ children }: { children: ReactNode }) => <SessionProvider session={s}>{children}</SessionProvider>;

    const { result } = renderHook(() => useProjectWritable(), { wrapper });
    expect(result.current).toBe(false);
    expect(defaultSession().canEdit().ok).toBe(true);

    act(() => s.file.setState({ source: memorySource(new Folder('Beta')) }));
    expect(result.current).toBe(true);
  });
});
