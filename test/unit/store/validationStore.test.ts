import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { defaultSession } from '@/session';
import { enablePatches } from 'immer';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useValidationStore, subscribeValidationAutoRun } from '@/store/validationStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { memorySource } from '@/platform/projectSource';

enablePatches();

async function setupStores() {
  useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
  useNavigationStore.setState({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }] });
  useValidationStore.setState({ report: null, status: 'idle' });

  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': serializeCanvas({
      apiVersion: 'archcanvas/v1',
      project: { name: 'ValidationStoreTest' },
      nodes: [{ id: 'svc-a', type: 'compute/service' }],
      edges: [],
    } as any),
  });
  await useFileStore.getState().openProject(memorySource(fs));
  await useRegistryStore.getState().initialize();
  useRegistryStore.setState({ loadWarnings: [] });
}

describe('validationStore.runValidation', () => {
  beforeEach(setupStores);

  it('reads the live canvas + registry and stores a report', () => {
    const report = useValidationStore.getState().runValidation();
    expect(report.canvasId).toBe(ROOT_CANVAS_KEY);
    expect(useValidationStore.getState().report).toEqual(report);
    expect(useValidationStore.getState().status).toBe('done');
  });

  it('defaults to the current navigation scope when canvasId is omitted', () => {
    const report = useValidationStore.getState().runValidation();
    expect(report.canvasId).toBe(useNavigationStore.getState().currentCanvasId);
  });

  it('returns an empty report when the canvas is missing', () => {
    const report = useValidationStore.getState().runValidation('does-not-exist');
    expect(report.findings).toEqual([]);
    expect(report.summary).toEqual({ error: 0, critical: 0, warning: 0, info: 0, total: 0 });
    expect(useValidationStore.getState().status).toBe('done');
  });

  it('adds a nodedef-copy-outdated warning per loader warning, counted in the summary', () => {
    const before = useValidationStore.getState().runValidation().summary;
    useRegistryStore.setState({
      loadWarnings: [{ file: 'old.yaml', message: 'old.yaml is an older copy of the built-in type compute/service (0.0.1 < 1.0.0), so the built-in is used. Raise its version to use your copy.' }],
    });
    const report = useValidationStore.getState().runValidation();
    const f = report.findings.filter((x) => x.ruleId === 'nodedef-copy-outdated');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', file: 'archcanvas/nodedefs/old.yaml', canvasId: ROOT_CANVAS_KEY });
    expect(report.summary.warning).toBe(before.warning + 1);
    expect(report.summary.total).toBe(before.total + 1);
  });

  it('clear() resets report and status', () => {
    useValidationStore.getState().runValidation();
    useValidationStore.getState().clear();
    expect(useValidationStore.getState().report).toBeNull();
    expect(useValidationStore.getState().status).toBe('idle');
  });
});

describe('subscribeValidationAutoRun', () => {
  beforeEach(async () => {
    await setupStores();
    useValidationStore.setState({ report: null, status: 'idle' });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('re-runs when the registry loader warnings change', () => {
    const unsubscribe = subscribeValidationAutoRun(defaultSession());
    try {
      useRegistryStore.setState({ loadWarnings: [{ file: 'old.yaml', message: 'm' }] });
      vi.advanceTimersByTime(500);
      expect(useValidationStore.getState().report?.findings.some((f) => f.ruleId === 'nodedef-copy-outdated')).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('re-runs when the registry is replaced with no warning change', () => {
    const unsubscribe = subscribeValidationAutoRun(defaultSession());
    try {
      useRegistryStore.setState({ registry: { ...useRegistryStore.getState().registry! } as any });
      vi.advanceTimersByTime(500);
      expect(useValidationStore.getState().report).not.toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('re-runs once when the registry is replaced, even with the warnings changing too', () => {
    const unsubscribe = subscribeValidationAutoRun(defaultSession());
    const spy = vi.spyOn(useValidationStore.getState(), 'runValidation');
    try {
      const registry = useRegistryStore.getState().registry;
      useRegistryStore.setState({ registry: { ...registry! } as any });
      expect(useValidationStore.getState().report).toBeNull();
      useRegistryStore.setState({ registry: { ...registry! } as any, loadWarnings: [{ file: 'a.yaml', message: 'm' }] });
      vi.advanceTimersByTime(500);
      expect(useValidationStore.getState().report).not.toBeNull();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      spy.mockRestore();
    }
  });

  it('does not re-run for an unrelated registry store update', () => {
    const unsubscribe = subscribeValidationAutoRun(defaultSession());
    try {
      useRegistryStore.setState({ updatesCheckStatus: 'checking' });
      vi.advanceTimersByTime(500);
      expect(useValidationStore.getState().report).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('coalesces rapid canvas mutations into a single debounced run', () => {
    const unsubscribe = subscribeValidationAutoRun(defaultSession());
    try {
      // Simulate several rapid mutations in quick succession.
      for (let i = 0; i < 5; i++) {
        useFileStore.getState().updateCanvasData(ROOT_CANVAS_KEY, {
          nodes: [{ id: `svc-${i}`, type: 'compute/service' }],
          edges: [],
        });
      }
      expect(useValidationStore.getState().report).toBeNull();

      vi.advanceTimersByTime(500);

      expect(useValidationStore.getState().report).not.toBeNull();
      expect(useValidationStore.getState().status).toBe('done');
    } finally {
      unsubscribe();
    }
  });

  it('re-runs when the active canvas scope changes', () => {
    const unsubscribe = subscribeValidationAutoRun(defaultSession());
    try {
      useNavigationStore.setState({ currentCanvasId: 'some-other-scope', breadcrumb: [{ canvasId: 'some-other-scope', displayName: 'Other' }] });
      vi.advanceTimersByTime(500);
      expect(useValidationStore.getState().report).not.toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('stops re-running after unsubscribe', () => {
    const unsubscribe = subscribeValidationAutoRun(defaultSession());
    unsubscribe();
    useFileStore.getState().updateCanvasData(ROOT_CANVAS_KEY, { nodes: [], edges: [] });
    vi.advanceTimersByTime(500);
    expect(useValidationStore.getState().report).toBeNull();
  });

  it('is idempotent: a second subscribe returns the same unsubscribe without adding listeners', () => {
    const unsub1 = subscribeValidationAutoRun(defaultSession());
    const unsub2 = subscribeValidationAutoRun(defaultSession());
    try {
      expect(unsub2).toBe(unsub1);
      // A single mutation still yields a single debounced run (one live subscription).
      useFileStore.getState().updateCanvasData(ROOT_CANVAS_KEY, {
        nodes: [{ id: 'svc-x', type: 'compute/service' }],
        edges: [],
      });
      vi.advanceTimersByTime(500);
      expect(useValidationStore.getState().report).not.toBeNull();
    } finally {
      unsub1();
    }
  });
});

describe('validationStore.runValidation on an extending project', () => {
  beforeEach(async () => {
    await setupStores();
  });
  afterEach(() => useBaseStore.getState().reset());

  function extend() {
    const patch = { edges: [{ from: { node: 'a' }, to: { node: 'b' }, add: true }] };
    const loaded = { filePath: 'archcanvas/main.yaml', data: patch };
    useFileStore.setState({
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
    useBaseStore.getState().reset();
    const alone = useValidationStore.getState().runValidation();
    useBaseStore.setState({ status: 'ready', baseName: 'core', version: 1, canvases: new Map([[ROOT_CANVAS_KEY, baseCanvas as never]]) });
    const combined = useValidationStore.getState().runValidation();
    expect(JSON.stringify(alone.findings)).not.toContain('"a"');
    expect(JSON.stringify(combined.findings)).toMatch(/\ba\b/);
  });
});
