import { describe, it, expect, beforeEach, vi } from 'vitest';
import { enablePatches } from 'immer';
import { writeRefusalText } from '@/store/writeRefusal';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { createTestSession } from '../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

const canEdit = (canvasId: string) => session.canEdit(canvasId);
const isWritableNow = () => session.canEdit().ok;

const issue = { code: 'file-unparseable' as const, severity: 'error' as const, file: 'x', message: 'bad' };

async function open() {
  session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
  session.diskSync.getState().reset();
  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': serializeCanvas({
      apiVersion: 'archcanvas/v1',
      project: { name: 'Gate' },
      nodes: [{ id: 'a', type: 'compute/service' }],
    } as never),
  });
  await session.file.getState().openProject(memorySource(fs));
  await session.types.getState().initialize();
  session.history.getState().clear();
  return fs;
}

const viewOnly = (fs: InMemoryFileSystem) => session.file.setState({ source: snapshotSource(fs, 'Gate', 'd') });
const unreadable = () => session.diskSync.setState({ readOnly: new Map([[ROOT_CANVAS_KEY, issue]]) });

describe('canEdit', () => {
  let fs: InMemoryFileSystem;
  beforeEach(async () => {
    fs = await open();
  });

  it('allows a writable project with a healthy canvas, and no project at all', () => {
    expect(canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: true });
    session.file.setState({ source: null });
    expect(isWritableNow()).toBe(true);
  });

  it('refuses a view-only source with project-view-only', () => {
    viewOnly(fs);
    expect(isWritableNow()).toBe(false);
    expect(canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: false, reason: 'project-view-only' });
  });

  it('refuses an unreadable canvas with canvas-unreadable', () => {
    unreadable();
    expect(isWritableNow()).toBe(true);
    expect(canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: false, reason: 'canvas-unreadable' });
  });

  it('puts the project reason first when both apply', () => {
    viewOnly(fs);
    unreadable();
    expect(canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: false, reason: 'project-view-only' });
  });

  it('reads capabilities at the moment of use', () => {
    viewOnly(fs);
    expect(canEdit(ROOT_CANVAS_KEY).ok).toBe(false);
    session.file.setState({ source: memorySource(fs) });
    expect(canEdit(ROOT_CANVAS_KEY).ok).toBe(true);
  });
});

describe('the engine path', () => {
  it('returns PROJECT_VIEW_ONLY for a view-only source and changes nothing', async () => {
    const fs = await open();
    viewOnly(fs);
    const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    const result = session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' });
    expect(result).toEqual({ ok: false, error: { code: 'PROJECT_VIEW_ONLY' } });
    expect(session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(before);
  });

  it('still returns CANVAS_READ_ONLY for an unreadable canvas', async () => {
    await open();
    unreadable();
    const result = session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' });
    expect(result).toEqual({ ok: false, error: { code: 'CANVAS_READ_ONLY', canvasId: ROOT_CANVAS_KEY } });
  });

  it('words the refusal', () => {
    expect(writeRefusalText({ ok: false, error: { code: 'PROJECT_VIEW_ONLY' } })).toBe(VIEW_ONLY_TEXT);
  });
});

describe('undo and redo', () => {
  for (const [name, block] of [
    ['a view-only project', (fs: InMemoryFileSystem) => viewOnly(fs)],
    ['an unreadable canvas', () => unreadable()],
  ] as const) {
    it(`are no-ops for ${name}`, async () => {
      const fs = await open();
      expect(session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' }).ok).toBe(true);
      const afterAdd = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
      block(fs);
      session.history.getState().undo();
      expect(session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(afterAdd);
      expect(session.history.getState().undoStack).toHaveLength(1);
      session.file.setState({ source: memorySource(fs) });
      session.diskSync.getState().reset();
      session.history.getState().undo();
      expect(session.history.getState().redoStack).toHaveLength(1);
      block(fs);
      session.history.getState().redo();
      expect(session.history.getState().redoStack).toHaveLength(1);
    });
  }
});

describe('saveCanvas', () => {
  it('throws the view-only text before reading the disk', async () => {
    const fs = await open();
    viewOnly(fs);
    const readFile = vi.spyOn(fs, 'readFile');
    await expect(session.file.getState().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(VIEW_ONLY_TEXT);
    expect(readFile).toHaveBeenCalledTimes(0);
  });
});
