import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Session } from '@/session';
import { enablePatches } from 'immer';
import { subscribeValidationAutoRun } from '@/store/validationStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';
import { createTestSession } from '../../helpers/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

async function setupStores() {
  session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
  session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }] });
  session.validation.setState({ report: null, status: 'idle' });

  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': serializeCanvas({
      apiVersion: 'archcanvas/v1',
      project: { name: 'ValidationStoreTest' },
      nodes: [{ id: 'svc-a', type: 'compute/service' }],
      edges: [],
    } as any),
  });
  await session.file.getState().openProject(memorySource(fs));
  await session.types.getState().initialize();
  session.types.setState({ loadWarnings: [] });
}

describe('validationStore.runValidation', () => {
  beforeEach(setupStores);

  it('reads the live canvas + registry and stores a report', () => {
    const report = session.validation.getState().runValidation();
    expect(report.canvasId).toBe(ROOT_CANVAS_KEY);
    expect(session.validation.getState().report).toEqual(report);
    expect(session.validation.getState().status).toBe('done');
  });

  it('defaults to the current navigation scope when canvasId is omitted', () => {
    const report = session.validation.getState().runValidation();
    expect(report.canvasId).toBe(session.navigation.getState().currentCanvasId);
  });

  it('returns an empty report when the canvas is missing', () => {
    const report = session.validation.getState().runValidation('does-not-exist');
    expect(report.findings).toEqual([]);
    expect(report.summary).toEqual({ error: 0, critical: 0, warning: 0, info: 0, total: 0 });
    expect(session.validation.getState().status).toBe('done');
  });

  it('adds a nodedef-copy-outdated warning per loader warning, counted in the summary', () => {
    const before = session.validation.getState().runValidation().summary;
    session.types.setState({
      loadWarnings: [{ file: 'old.yaml', message: 'old.yaml is an older copy of the built-in type compute/service (0.0.1 < 1.0.0), so the built-in is used. Raise its version to use your copy.' }],
    });
    const report = session.validation.getState().runValidation();
    const f = report.findings.filter((x) => x.ruleId === 'nodedef-copy-outdated');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', file: 'archcanvas/nodedefs/old.yaml', canvasId: ROOT_CANVAS_KEY });
    expect(report.summary.warning).toBe(before.warning + 1);
    expect(report.summary.total).toBe(before.total + 1);
  });

  it('clear() resets report and status', () => {
    session.validation.getState().runValidation();
    session.validation.getState().clear();
    expect(session.validation.getState().report).toBeNull();
    expect(session.validation.getState().status).toBe('idle');
  });
});

describe('subscribeValidationAutoRun', () => {
  beforeEach(async () => {
    await setupStores();
    session.validation.setState({ report: null, status: 'idle' });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('re-runs when the registry loader warnings change', () => {
    const unsubscribe = subscribeValidationAutoRun(session);
    try {
      session.types.setState({ loadWarnings: [{ file: 'old.yaml', message: 'm' }] });
      vi.advanceTimersByTime(500);
      expect(session.validation.getState().report?.findings.some((f) => f.ruleId === 'nodedef-copy-outdated')).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('re-runs when the registry is replaced with no warning change', () => {
    const unsubscribe = subscribeValidationAutoRun(session);
    try {
      session.types.setState({ registry: { ...session.types.getState().registry! } as any });
      vi.advanceTimersByTime(500);
      expect(session.validation.getState().report).not.toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('re-runs once when the registry is replaced, even with the warnings changing too', () => {
    const unsubscribe = subscribeValidationAutoRun(session);
    const spy = vi.spyOn(session.validation.getState(), 'runValidation');
    try {
      const registry = session.types.getState().registry;
      session.types.setState({ registry: { ...registry! } as any });
      expect(session.validation.getState().report).toBeNull();
      session.types.setState({ registry: { ...registry! } as any, loadWarnings: [{ file: 'a.yaml', message: 'm' }] });
      vi.advanceTimersByTime(500);
      expect(session.validation.getState().report).not.toBeNull();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      spy.mockRestore();
    }
  });

  it('does not re-run for an unrelated registry store update', () => {
    const unsubscribe = subscribeValidationAutoRun(session);
    try {
      session.types.setState({ updatesCheckStatus: 'checking' });
      vi.advanceTimersByTime(500);
      expect(session.validation.getState().report).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('coalesces rapid canvas mutations into a single debounced run', () => {
    const unsubscribe = subscribeValidationAutoRun(session);
    try {
      // Simulate several rapid mutations in quick succession.
      for (let i = 0; i < 5; i++) {
        session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, {
          nodes: [{ id: `svc-${i}`, type: 'compute/service' }],
          edges: [],
        });
      }
      expect(session.validation.getState().report).toBeNull();

      vi.advanceTimersByTime(500);

      expect(session.validation.getState().report).not.toBeNull();
      expect(session.validation.getState().status).toBe('done');
    } finally {
      unsubscribe();
    }
  });

  it('re-runs when the active canvas scope changes', () => {
    const unsubscribe = subscribeValidationAutoRun(session);
    try {
      session.navigation.setState({ currentCanvasId: 'some-other-scope', breadcrumb: [{ canvasId: 'some-other-scope', displayName: 'Other' }] });
      vi.advanceTimersByTime(500);
      expect(session.validation.getState().report).not.toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('stops re-running after unsubscribe', () => {
    const unsubscribe = subscribeValidationAutoRun(session);
    unsubscribe();
    session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, { nodes: [], edges: [] });
    vi.advanceTimersByTime(500);
    expect(session.validation.getState().report).toBeNull();
  });

  it('is idempotent: a second subscribe returns the same unsubscribe without adding listeners', () => {
    const unsub1 = subscribeValidationAutoRun(session);
    const unsub2 = subscribeValidationAutoRun(session);
    try {
      expect(unsub2).toBe(unsub1);
      // A single mutation still yields a single debounced run (one live subscription).
      session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, {
        nodes: [{ id: 'svc-x', type: 'compute/service' }],
        edges: [],
      });
      vi.advanceTimersByTime(500);
      expect(session.validation.getState().report).not.toBeNull();
    } finally {
      unsub1();
    }
  });
});

describe('validationStore.runValidation on an extending project', () => {
  beforeEach(async () => {
    await setupStores();
  });
  afterEach(() => session.base.getState().reset());

  function extend() {
    const patch = { edges: [{ from: { node: 'a' }, to: { node: 'b' }, add: true }] };
    const loaded = { filePath: 'archcanvas/main.yaml', data: patch };
    session.file.setState({
      project: {
        root: loaded,
        canvases: new Map([[ROOT_CANVAS_KEY, loaded]]),
        byFile: new Map([['archcanvas/main.yaml', loaded]]),
        errors: [],
        extends: 'core',
      } as never,
    });
  }
  const baseCanvas = {
    nodes: [{ id: 'a', type: 'compute/service' }, { id: 'b', type: 'data/database' }],
  };

  it('validates the combined canvas once the base is ready', () => {
    extend();
    session.base.getState().reset();
    const alone = session.validation.getState().runValidation();
    session.base.setState({ status: 'ready', baseName: 'core', version: 1, canvases: new Map([[ROOT_CANVAS_KEY, baseCanvas as never]]) });
    const combined = session.validation.getState().runValidation();
    expect(JSON.stringify(alone.findings)).not.toContain('"a"');
    expect(JSON.stringify(combined.findings)).toMatch(/\ba\b/);
  });
});
