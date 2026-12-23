import { describe, it, expect, beforeEach, vi } from 'vitest';
import { enablePatches } from 'immer';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { defaultSession } from '@/session/bridge';
import { writeRefusalText } from '@/store/writeRefusal';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';

enablePatches();

const canEdit = (canvasId: string) => defaultSession().canEdit(canvasId);
const isWritableNow = () => defaultSession().canEdit().ok;

const issue = { code: 'file-unparseable' as const, severity: 'error' as const, file: 'x', message: 'bad' };

async function open() {
  useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
  useDiskSyncStore.getState().reset();
  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': serializeCanvas({
      apiVersion: 'archcanvas/v1',
      project: { name: 'Gate' },
      nodes: [{ id: 'a', type: 'compute/service' }],
    } as never),
  });
  await useFileStore.getState().openProject(memorySource(fs));
  await useRegistryStore.getState().initialize();
  useHistoryStore.getState().clear();
  return fs;
}

const viewOnly = (fs: InMemoryFileSystem) => useFileStore.setState({ source: snapshotSource(fs, 'Gate', 'd') });
const unreadable = () => useDiskSyncStore.setState({ readOnly: new Map([[ROOT_CANVAS_KEY, issue]]) });

describe('canEdit', () => {
  let fs: InMemoryFileSystem;
  beforeEach(async () => {
    fs = await open();
  });

  it('allows a writable project with a healthy canvas, and no project at all', () => {
    expect(canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: true });
    useFileStore.setState({ source: null });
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
    useFileStore.setState({ source: memorySource(fs) });
    expect(canEdit(ROOT_CANVAS_KEY).ok).toBe(true);
  });
});

describe('the engine path', () => {
  it('returns PROJECT_VIEW_ONLY for a view-only source and changes nothing', async () => {
    const fs = await open();
    viewOnly(fs);
    const before = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    const result = useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' });
    expect(result).toEqual({ ok: false, error: { code: 'PROJECT_VIEW_ONLY' } });
    expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(before);
  });

  it('still returns CANVAS_READ_ONLY for an unreadable canvas', async () => {
    await open();
    unreadable();
    const result = useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' });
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
      expect(useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' }).ok).toBe(true);
      const afterAdd = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
      block(fs);
      useHistoryStore.getState().undo();
      expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(afterAdd);
      expect(useHistoryStore.getState().undoStack).toHaveLength(1);
      useFileStore.setState({ source: memorySource(fs) });
      useDiskSyncStore.getState().reset();
      useHistoryStore.getState().undo();
      expect(useHistoryStore.getState().redoStack).toHaveLength(1);
      block(fs);
      useHistoryStore.getState().redo();
      expect(useHistoryStore.getState().redoStack).toHaveLength(1);
    });
  }
});

describe('saveCanvas', () => {
  it('throws the view-only text before reading the disk', async () => {
    const fs = await open();
    viewOnly(fs);
    const readFile = vi.spyOn(fs, 'readFile');
    await expect(useFileStore.getState().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(VIEW_ONLY_TEXT);
    expect(readFile).toHaveBeenCalledTimes(0);
  });
});
