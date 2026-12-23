import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { StatusBar } from '@/components/layout/StatusBar';
import { useFileStore } from '@/store/fileStore';
import { useHistoryStore } from '@/store/historyStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { useNavigationStore } from '@/store/navigationStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { memorySource } from '@/platform/projectSource';

vi.mock('motion/react', () => ({
  motion: {
    span: ({ children, ...props }: Record<string, unknown>) => <span {...props}>{children as React.ReactNode}</span>,
    button: ({ children, ...props }: Record<string, unknown>) => <button {...props}>{children as React.ReactNode}</button>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => false,
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: vi.fn((selector) => selector({ statusBarDensity: 'comfortable' })),
}));
vi.mock('@/store/registryStore', () => ({
  useRegistryStore: Object.assign(
    vi.fn((selector) =>
      selector({
        builtinCount: 0, projectLocalCount: 0, overrides: [], loadErrors: [],
        availableUpdates: new Map(),
      }),
    ),
    { getState: () => ({ setInherited: () => {}, initialize: () => Promise.resolve() }) },
  ),
  // The session's types store, as the project's open and base reset reach it.
  createTypesStore: () => ({
    getState: () => ({ setInherited: () => {}, initialize: () => Promise.resolve() }),
    setState: () => {},
    subscribe: () => () => {},
  }),
  computeEffectiveUpdateCount: () => 0,
}));
vi.mock('@/store/uiStore', () => ({
  useUiStore: vi.fn((selector) => selector({ openRegistryPanel: vi.fn(), openValidationPanel: vi.fn() })),
}));

const M = 'archcanvas/main.yaml';
const S = 'archcanvas/svc-api.yaml';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const yamlOf = (d: Record<string, unknown>) => serializeCanvas(d as any);

describe("StatusBar: files that can't be loaded", () => {
  let fs: InMemoryFileSystem;
  const indicator = () => screen.queryByTestId('unloadable-files-indicator');

  beforeEach(async () => {
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    useHistoryStore.getState().clear();
    useDiskSyncStore.getState().reset();
    useNavigationStore.getState().goToRoot();
    fs = new InMemoryFileSystem('Test');
    fs.seed({
      [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'svc-api', ref: 'svc-api.yaml' }] }),
      [S]: yamlOf({ id: 'svc-api', type: 'compute/service' }),
    });
    await useFileStore.getState().openProject(memorySource(fs));
  });

  afterEach(() => useDiskSyncStore.getState().reset());

  it('is hidden while every subsystem loads', () => {
    render(<StatusBar />);
    expect(indicator()).toBeNull();
  });

  it("counts a subsystem whose file was deleted, and opens it on click", async () => {
    await fs.deleteFile(S);
    await useDiskSyncStore.getState().applyBatch([{ path: S, content: null }]);
    render(<StatusBar />);
    expect(indicator()!.textContent).toBe("1 file can't be loaded");
    fireEvent.click(indicator()!);
    expect(useNavigationStore.getState().currentCanvasId).toBe('svc-api');
  });

  it('counts a subsystem whose file was broken at open', async () => {
    fs.seed({ [S]: 'nodes: [' });
    await useFileStore.getState().openProject(memorySource(fs));
    render(<StatusBar />);
    expect(indicator()!.textContent).toBe("1 file can't be loaded");
  });

  it('leaves out the canvas on screen, which shows its own notice', async () => {
    useNavigationStore.getState().diveIn('svc-api');
    await fs.deleteFile(S);
    await useDiskSyncStore.getState().applyBatch([{ path: S, content: null }]);
    render(<StatusBar />);
    expect(indicator()).toBeNull();
    // The project is still open; only this canvas isn't loaded.
    expect(screen.getByTestId('status-bar').textContent).not.toContain('No project open');
    expect(screen.getByTestId('status-bar').textContent).toContain('svc-api');
  });
});
