import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { Canvas } from '@/types';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY, type LoadedCanvas } from '@/storage/fileResolver';
import { getFrameModel, shownProject, useFrameModel } from '@/store/frameModel';
import { createTestSession, wrapperFor } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const ZB = c({ nodes: [{ id: 'z', type: 'zone/namespace', contains: ['api'] }, { id: 'api', type: 'compute/service' }] });
const PATCH = c({ extends: 'core', nodes: [{ id: 'api2', type: 'compute/service', add: true }, { id: 'z', contains: { append: ['api2'] } }] });

/** `files`: canvas id -> [file path, data]; the root is under ROOT_CANVAS_KEY. */
function open(files: Record<string, [string, Canvas]>, extendsName?: string) {
  const canvases = new Map<string, LoadedCanvas>();
  for (const [id, [filePath, data]] of Object.entries(files)) canvases.set(id, { filePath, data });
  const root = canvases.get(ROOT_CANVAS_KEY)!;
  session.file.setState({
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
  session.base.setState({ status: 'ready', baseName: 'core', canvases: new Map(Object.entries(canvases)), version });
}

describe('frameModel store adapter', () => {
  beforeEach(() => {
    session.file.setState({ project: null });
    session.base.getState().reset();
  });

  it('an own project is used as it is', () => {
    openRoot(ZB);
    expect(getFrameModel(session, ROOT_CANVAS_KEY)!.frames.get('z')!.members).toEqual(['api']);
    expect(getFrameModel(session, 'nope')).toBeUndefined();
  });

  it('an extending project has no model until its base is ready', () => {
    openRoot(PATCH, 'core');
    for (const status of ['idle', 'loading', 'needs-cli', 'failed'] as const) {
      session.base.setState({ status, version: 0 });
      expect(getFrameModel(session, ROOT_CANVAS_KEY)).toBeUndefined();
    }
    baseReady({ [ROOT_CANVAS_KEY]: ZB });
    expect(getFrameModel(session, ROOT_CANVAS_KEY)!.frames.get('z')!.members).toEqual(['api', 'api2']);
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
    expect([...shownProject(session)!.byFile.keys()]).toEqual(['archcanvas/main.yaml', 'archcanvas/sub.yaml']);
    expect(getFrameModel(session, 'sub')!.label).toMatchObject({ kind: 'in-zone', zoneName: 'Cluster' });
    expect(getFrameModel(session, 'sub')!.frames.get('z')!.members).toEqual(['w']);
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
    expect(() => getFrameModel(session, ROOT_CANVAS_KEY)).not.toThrow();
    expect(getFrameModel(session, 'extra')).toBeUndefined();
    expect(shownProject(session)!.byFile.has('archcanvas/extra.yaml')).toBe(false);
  });

  it('memoised until the canvases, base version or base status change', () => {
    openRoot(ZB);
    const first = getFrameModel(session, ROOT_CANVAS_KEY);
    expect(getFrameModel(session, ROOT_CANVAS_KEY)).toBe(first);
    session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, c({ nodes: [{ id: 'api', type: 'compute/service' }] }));
    expect(getFrameModel(session, ROOT_CANVAS_KEY)).not.toBe(first);

    openRoot(PATCH, 'core');
    baseReady({ [ROOT_CANVAS_KEY]: ZB });
    const ext = getFrameModel(session, ROOT_CANVAS_KEY);
    expect(getFrameModel(session, ROOT_CANVAS_KEY)).toBe(ext);
    session.base.setState({ version: 2 });
    const next = getFrameModel(session, ROOT_CANVAS_KEY);
    expect(next).not.toBe(ext);
    session.base.setState({ status: 'loading' });
    expect(getFrameModel(session, ROOT_CANVAS_KEY)).toBeUndefined();
  });

  it('useFrameModel follows the base', () => {
    openRoot(PATCH, 'core');
    session.base.setState({ status: 'loading', version: 0 });
    const { result } = renderHook(() => useFrameModel(ROOT_CANVAS_KEY), { wrapper: wrapperFor(session) });
    expect(result.current).toBeUndefined();
    act(() => baseReady({ [ROOT_CANVAS_KEY]: ZB }));
    expect(result.current!.frames.has('z')).toBe(true);
  });
});
