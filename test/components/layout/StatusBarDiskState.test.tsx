import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { StatusBar } from '@/components/layout/StatusBar';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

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

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const M = 'archcanvas/main.yaml';
const S = 'archcanvas/svc-api.yaml';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const yamlOf = (d: Record<string, unknown>) => serializeCanvas(d as any);

describe("StatusBar: files that can't be loaded", () => {
  let fs: InMemoryFileSystem;
  const indicator = () => screen.queryByTestId('unloadable-files-indicator');

  beforeEach(async () => {
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    session.history.getState().clear();
    session.diskSync.getState().reset();
    session.navigation.getState().goToRoot();
    fs = new InMemoryFileSystem('Test');
    fs.seed({
      [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'svc-api', ref: 'svc-api.yaml' }] }),
      [S]: yamlOf({ id: 'svc-api', type: 'compute/service' }),
    });
    await session.file.getState().openProject(memorySource(fs));
  });

  afterEach(() => session.diskSync.getState().reset());

  it('is hidden while every subsystem loads', () => {
    renderInSession(<StatusBar />, session);
    expect(indicator()).toBeNull();
  });

  it("counts a subsystem whose file was deleted, and opens it on click", async () => {
    await fs.deleteFile(S);
    await session.diskSync.getState().applyBatch([{ path: S, content: null }]);
    renderInSession(<StatusBar />, session);
    expect(indicator()!.textContent).toBe("1 file can't be loaded");
    fireEvent.click(indicator()!);
    expect(session.navigation.getState().currentCanvasId).toBe('svc-api');
  });

  it('counts a subsystem whose file was broken at open', async () => {
    fs.seed({ [S]: 'nodes: [' });
    await session.file.getState().openProject(memorySource(fs));
    renderInSession(<StatusBar />, session);
    expect(indicator()!.textContent).toBe("1 file can't be loaded");
  });

  it('leaves out the canvas on screen, which shows its own notice', async () => {
    session.navigation.getState().diveIn('svc-api');
    await fs.deleteFile(S);
    await session.diskSync.getState().applyBatch([{ path: S, content: null }]);
    renderInSession(<StatusBar />, session);
    expect(indicator()).toBeNull();
    // The project is still open; only this canvas isn't loaded.
    expect(screen.getByTestId('status-bar').textContent).not.toContain('No project open');
    expect(screen.getByTestId('status-bar').textContent).toContain('svc-api');
  });
});
