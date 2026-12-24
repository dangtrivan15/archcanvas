import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { stringify } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ViewOnlyError, VIEW_ONLY_TEXT } from '@/platform/readOnlyFileSystem';
import type { GatedFileSystem } from '@/platform/writeGate';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { PlacementInput } from '@/core/layout/placement';
import type { Canvas } from '@/types';
import { installRemoteNodeDef, syncOfficialNodeDefs } from '@/shell/registryService';
import { createTestSession, openInSession } from '../../helpers/session';

const placeMock = vi.hoisted(() => ({ calls: 0, release: null as null | ((p: Map<string, { x: number; y: number }>) => void) }));
vi.mock('@/core/layout/placement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/layout/placement')>();
  return {
    ...actual,
    placeUnpositioned: vi.fn(() => {
      placeMock.calls++;
      return new Promise((resolve) => { placeMock.release = resolve as never; });
    }),
  };
});

const y = (d: Record<string, unknown>) => stringify(d);
const main = {
  apiVersion: 'archcanvas/v1',
  project: { name: 'P' },
  nodes: [{ id: 'api', type: 'compute/service' }],
};
const REFUSED = { ok: false, reason: 'project-view-only' };

afterEach(() => vi.unstubAllGlobals());

describe('a disposed session refuses', () => {
  it('canEdit for every scope', async () => {
    const session = createTestSession();
    const fs = await openInSession(session, { 'archcanvas/main.yaml': main });
    expect(session.canEdit()).toEqual({ ok: true });
    expect(session.canEdit(ROOT_CANVAS_KEY)).toEqual({ ok: true });
    expect(session.canEdit(fs)).toEqual({ ok: true });

    session.dispose();

    expect(session.canEdit()).toEqual(REFUSED);
    expect(session.canEdit(ROOT_CANVAS_KEY)).toEqual(REFUSED);
    expect(session.canEdit(fs)).toEqual(REFUSED);
  });

  it('a write through the session gate', async () => {
    const session = createTestSession();
    const inner = await openInSession(session, { 'archcanvas/main.yaml': main });
    const gated = session.file.getState().fs as GatedFileSystem;
    await gated.writeFile('archcanvas/before.txt', 'x');
    expect(await inner.exists('archcanvas/before.txt')).toBe(true);

    session.dispose();

    await expect(gated.writeFile('archcanvas/after.txt', 'y')).rejects.toBeInstanceOf(ViewOnlyError);
    expect(await inner.exists('archcanvas/after.txt')).toBe(false);
    expect(gated.refused).toEqual(['writeFile archcanvas/after.txt']);
  });

  it('registry installs and official sync, with no request made', async () => {
    const session = createTestSession();
    const fs = await openInSession(session, { 'archcanvas/main.yaml': main });
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const ref = { namespace: 'ns', name: 'thing', latestVer: '1.0.0' };

    // Positive control: a live session passes the gate (the action itself may then fail on the stub).
    const live = await installRemoteNodeDef(session, fs, ref).then(() => null, (e: Error) => e);
    expect(live?.message).not.toBe(VIEW_ONLY_TEXT);
    fetchSpy.mockClear();

    session.dispose();

    await expect(installRemoteNodeDef(session, fs, ref)).rejects.toThrow(VIEW_ONLY_TEXT);
    await expect(syncOfficialNodeDefs(session, fs)).rejects.toThrow(VIEW_ONLY_TEXT);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a base load: the opener is never called and the status stays', async () => {
    const opener = vi.fn<ProjectOpener>(async () => {
      const core = new InMemoryFileSystem('core');
      core.seed({ 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [] }) });
      return core;
    });
    const session = createTestSession({ openBase: opener });
    session.file.setState({
      fs: new InMemoryFileSystem('app'),
      status: 'loaded',
      project: {
        root: { filePath: 'archcanvas/main.yaml', data: { apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } } } },
        canvases: new Map(),
        byFile: new Map(),
        errors: [],
        extends: 'core',
      } as never,
    });
    await session.base.getState().load();
    expect(opener).toHaveBeenCalled();
    expect(session.base.getState().status).toBe('ready');
    opener.mockClear();

    session.dispose();
    await session.base.getState().load();
    await session.base.getState().reload();

    expect(opener).not.toHaveBeenCalled();
    expect(session.base.getState().status).toBe('ready');
  });

  it('placement: a late result is dropped, and ensure starts nothing', async () => {
    const session = createTestSession();
    const input: PlacementInput = { canvas: { nodes: [{ id: 'n1', type: 'x', displayName: 'N1' }], edges: [] } as Canvas };
    placeMock.calls = 0;

    session.placement.getState().ensure('c', input);
    expect(placeMock.calls).toBe(1);
    const release = placeMock.release!;

    session.dispose();
    release(new Map([['n1', { x: 1, y: 2 }]]));
    await Promise.resolve();
    await Promise.resolve();
    expect(session.placement.getState().results.size).toBe(0);

    session.placement.getState().ensure('d', input);
    expect(placeMock.calls).toBe(1);
  });

  it('placement control: a live session keeps a result that lands', async () => {
    const session = createTestSession();
    const input: PlacementInput = { canvas: { nodes: [{ id: 'n1', type: 'x', displayName: 'N1' }], edges: [] } as Canvas };
    session.placement.getState().ensure('c', input);
    placeMock.release!(new Map([['n1', { x: 1, y: 2 }]]));
    await vi.waitFor(() => expect(session.placement.getState().results.size).toBe(1));
  });
});
