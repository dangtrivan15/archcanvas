import { describe, it, expect, beforeEach } from 'vitest';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { getCombined, toCombined } from '@/store/combinedCanvas';

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const baseRoot = c({ nodes: [{ id: 'api', type: 'compute/service' }] });

function open(patch: Canvas, extendsName: string | null = 'core') {
  const loaded = { filePath: '.archcanvas/main.yaml', data: patch, doc: undefined };
  useFileStore.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT_CANVAS_KEY, loaded]]),
      byFile: new Map([['.archcanvas/main.yaml', loaded]]),
      errors: [],
      extends: extendsName ?? undefined,
    } as never,
  });
  return loaded;
}

function baseReady(version = 1, canvases = new Map([[ROOT_CANVAS_KEY, baseRoot]])) {
  useBaseStore.setState({ status: 'ready', baseName: 'core', canvases, version });
}

describe('combinedCanvas', () => {
  beforeEach(() => {
    useFileStore.setState({ project: null });
    useBaseStore.getState().reset();
  });

  it('getCombined returns the same object for the same patch data and base version', () => {
    open(c({ nodes: [{ id: 'api', displayName: 'A' }] }));
    baseReady();
    const first = getCombined(ROOT_CANVAS_KEY);
    expect(first).toBeDefined();
    expect(getCombined(ROOT_CANVAS_KEY)).toBe(first);
  });

  it('a new patch data object or a version bump recomputes', () => {
    open(c({ nodes: [{ id: 'api', displayName: 'A' }] }));
    baseReady();
    const first = getCombined(ROOT_CANVAS_KEY);
    open(c({ nodes: [{ id: 'api', displayName: 'B' }] }));
    const second = getCombined(ROOT_CANVAS_KEY);
    expect(second).not.toBe(first);
    expect(getCombined(ROOT_CANVAS_KEY)).toBe(second);
    baseReady(2);
    expect(getCombined(ROOT_CANVAS_KEY)).not.toBe(second);
  });

  it('undefined while the base is not ready, or the project does not extend', () => {
    open(c({}));
    useBaseStore.setState({ status: 'loading', version: 0 });
    expect(getCombined(ROOT_CANVAS_KEY)).toBeUndefined();
    baseReady();
    open(c({}), null);
    expect(getCombined(ROOT_CANVAS_KEY)).toBeUndefined();
  });

  it('a base canvas this project has no file for is the base as is', () => {
    open(c({}));
    const sub = c({ nodes: [{ id: 'w', type: 'compute/worker' }] });
    baseReady(1, new Map([[ROOT_CANVAS_KEY, baseRoot], ['sub', sub]]));
    const r = getCombined('sub')!;
    expect(r.canvas).toBe(sub);
    expect(getCombined('sub')).toBe(r);
  });

  it('toCombined composes each own canvas over its base canvas', () => {
    open(c({}));
    baseReady();
    const out = toCombined(new Map([[ROOT_CANVAS_KEY, c({ nodes: [{ id: 'api', displayName: 'Z' }] })]]));
    expect(out.get(ROOT_CANVAS_KEY)?.nodes?.[0]).toMatchObject({ type: 'compute/service', displayName: 'Z' });
  });
});
