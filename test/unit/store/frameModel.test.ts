import { describe, it, expect, beforeEach } from 'vitest';
import { defaultSession } from '@/session/bridge';
import { renderHook, act } from '@testing-library/react';
import type { Canvas } from '@/types';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY, type LoadedCanvas } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { getFrameModel, shownProject, useFrameModel } from '@/store/frameModel';

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const ZB = c({ nodes: [{ id: 'z', type: 'zone/namespace', contains: ['api'] }, { id: 'api', type: 'compute/service' }] });
const PATCH = c({ extends: 'core', nodes: [{ id: 'api2', type: 'compute/service', add: true }, { id: 'z', contains: { append: ['api2'] } }] });

/** `files`: canvas id -> [file path, data]; the root is under ROOT_CANVAS_KEY. */
function open(files: Record<string, [string, Canvas]>, extendsName?: string) {
  const canvases = new Map<string, LoadedCanvas>();
  for (const [id, [filePath, data]] of Object.entries(files)) canvases.set(id, { filePath, data });
  const root = canvases.get(ROOT_CANVAS_KEY)!;
  useFileStore.setState({
    project: {
      root,
      canvases,
      byFile: new Map([...canvases.values()].map((l) => [l.filePath, l])),
      errors: [],
      extends: extendsName,
    } as never,
  });
}
const openRoot = (data: Canvas, extendsName?: string) => open({ [ROOT_CANVAS_KEY]: [MAIN_CANVAS_FILE, data] }, extendsName);

function baseReady(canvases: Record<string, Canvas>, version = 1) {
  useBaseStore.setState({ status: 'ready', baseName: 'core', canvases: new Map(Object.entries(canvases)), version });
}

describe('frameModel store adapter', () => {
  beforeEach(() => {
    useFileStore.setState({ project: null });
    useBaseStore.getState().reset();
  });

  it('an own project is used as it is', () => {
    openRoot(ZB);
    expect(getFrameModel(defaultSession(), ROOT_CANVAS_KEY)!.frames.get('z')!.members).toEqual(['api']);
    expect(getFrameModel(defaultSession(), 'nope')).toBeUndefined();
  });

  it('an extending project has no model until its base is ready', () => {
    openRoot(PATCH, 'core');
    for (const status of ['idle', 'loading', 'needs-cli', 'failed'] as const) {
      useBaseStore.setState({ status, version: 0 });
      expect(getFrameModel(defaultSession(), ROOT_CANVAS_KEY)).toBeUndefined();
    }
    baseReady({ [ROOT_CANVAS_KEY]: ZB });
    expect(getFrameModel(defaultSession(), ROOT_CANVAS_KEY)!.frames.get('z')!.members).toEqual(['api', 'api2']);
  });

  it("byFile keeps the base's file names", () => {
    open(
      {
        [ROOT_CANVAS_KEY]: [MAIN_CANVAS_FILE, c({ extends: 'core', nodes: [{ id: 'sub', ref: 'sub-patch.yaml' }] })],
        sub: ['archcanvas/sub-patch.yaml', c({ nodes: [{ id: 'w', displayName: 'Worker' }] })],
      },
      'core',
    );
    baseReady({
      [ROOT_CANVAS_KEY]: c({
        nodes: [{ id: 'cluster', type: 'zone/namespace', displayName: 'Cluster', contains: ['sub'] }, { id: 'sub', ref: 'sub.yaml' }],
      }),
      sub: c({ nodes: [{ id: 'z', type: 'zone/namespace', contains: ['w'] }, { id: 'w', type: 'compute/service' }] }),
    });
    expect([...shownProject(defaultSession())!.byFile.keys()]).toEqual(['archcanvas/main.yaml', 'archcanvas/sub.yaml']);
    expect(getFrameModel(defaultSession(), 'sub')!.label).toMatchObject({ kind: 'in-zone', zoneName: 'Cluster' });
    expect(getFrameModel(defaultSession(), 'sub')!.frames.get('z')!.members).toEqual(['w']);
  });

  it('a canvas holding { append } outside a patch is left out and nothing throws', () => {
    open(
      {
        [ROOT_CANVAS_KEY]: [MAIN_CANVAS_FILE, c({ extends: 'core', nodes: [{ id: 'extra', ref: 'extra.yaml', add: true }] })],
        extra: [
          'archcanvas/extra.yaml',
          c({ nodes: [{ id: 'z', type: 'zone/namespace', contains: { append: ['w'] } }, { id: 'w', type: 'compute/service' }] }),
        ],
      },
      'core',
    );
    baseReady({ [ROOT_CANVAS_KEY]: c({ nodes: [] }) });
    expect(() => getFrameModel(defaultSession(), ROOT_CANVAS_KEY)).not.toThrow();
    expect(getFrameModel(defaultSession(), 'extra')).toBeUndefined();
    expect(shownProject(defaultSession())!.byFile.has('archcanvas/extra.yaml')).toBe(false);
  });

  it('memoised until the canvases, base version or base status change', () => {
    openRoot(ZB);
    const first = getFrameModel(defaultSession(), ROOT_CANVAS_KEY);
    expect(getFrameModel(defaultSession(), ROOT_CANVAS_KEY)).toBe(first);
    useFileStore.getState().updateCanvasData(ROOT_CANVAS_KEY, c({ nodes: [{ id: 'api', type: 'compute/service' }] }));
    expect(getFrameModel(defaultSession(), ROOT_CANVAS_KEY)).not.toBe(first);

    openRoot(PATCH, 'core');
    baseReady({ [ROOT_CANVAS_KEY]: ZB });
    const ext = getFrameModel(defaultSession(), ROOT_CANVAS_KEY);
    expect(getFrameModel(defaultSession(), ROOT_CANVAS_KEY)).toBe(ext);
    useBaseStore.setState({ version: 2 });
    const next = getFrameModel(defaultSession(), ROOT_CANVAS_KEY);
    expect(next).not.toBe(ext);
    useBaseStore.setState({ status: 'loading' });
    expect(getFrameModel(defaultSession(), ROOT_CANVAS_KEY)).toBeUndefined();
  });

  it('useFrameModel follows the base', () => {
    openRoot(PATCH, 'core');
    useBaseStore.setState({ status: 'loading', version: 0 });
    const { result } = renderHook(() => useFrameModel(ROOT_CANVAS_KEY));
    expect(result.current).toBeUndefined();
    act(() => baseReady({ [ROOT_CANVAS_KEY]: ZB }));
    expect(result.current!.frames.has('z')).toBe(true);
  });
});
