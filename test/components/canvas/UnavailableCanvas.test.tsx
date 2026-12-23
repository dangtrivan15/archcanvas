import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { UnavailableCanvas } from '@/components/canvas/UnavailableCanvas';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: Record<string, unknown>) => {
      const { initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
      return <div {...rest}>{children as React.ReactNode}</div>;
    },
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => false,
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const M = 'archcanvas/main.yaml';
const S = 'archcanvas/svc-api.yaml';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const yamlOf = (d: Record<string, unknown>) => serializeCanvas(d as any);
const main = (...refs: { id: string; ref: string }[]) =>
  yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'svc-api', ref: 'svc-api.yaml' }, ...refs] });
const svc = yamlOf({ id: 'svc-api', type: 'compute/service', displayName: 'API Service' });

describe('UnavailableCanvas', () => {
  let fs: InMemoryFileSystem;

  async function open(files: Record<string, string>) {
    fs = new InMemoryFileSystem('Test');
    fs.seed(files);
    await session.file.getState().openProject(memorySource(fs));
  }

  beforeEach(() => {
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    session.history.getState().clear();
    session.diskSync.getState().reset();
    session.navigation.getState().goToRoot();
  });

  afterEach(() => session.diskSync.getState().reset());

  it('renders nothing on a loaded canvas', async () => {
    await open({ [M]: main(), [S]: svc });
    const { container, rerender } = renderInSession(<UnavailableCanvas />, session);
    expect(container.innerHTML).toBe('');
    session.navigation.getState().diveIn('svc-api');
    rerender(<UnavailableCanvas />);
    expect(container.innerHTML).toBe('');
  });

  it("says why the subsystem on screen isn't loaded; Go to parent returns to the canvas holding it", async () => {
    await open({ [M]: main(), [S]: svc });
    session.navigation.getState().diveIn('svc-api');
    await fs.deleteFile(S);
    await session.diskSync.getState().applyBatch([{ path: S, content: null }]);
    renderInSession(<UnavailableCanvas />, session);
    expect(screen.getByRole('status').textContent).toContain(
      "archcanvas/svc-api.yaml cannot be loaded: Failed to load ref 'svc-api.yaml': not found.",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Go to parent' }));
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(session.navigation.getState().breadcrumb).toHaveLength(1);
  });

  it('names the file a parse failure is about', async () => {
    await open({ [M]: main(), [S]: 'nodes: [' });
    session.navigation.setState({ currentCanvasId: 'svc-api' });
    renderInSession(<UnavailableCanvas />, session);
    expect(screen.getByRole('status').textContent).toMatch(/^archcanvas\/svc-api\.yaml cannot be loaded: .+\.Go to parent$/);
  });

  it("falls back to a generic message when no issue explains it", async () => {
    await open({ [M]: main(), [S]: svc });
    fs.seed({ [M]: main({ id: 'cache', ref: 'cache.yaml' }) });
    await session.diskSync.getState().applyBatch([{ path: M, content: await fs.readFile(M) }]);
    session.navigation.setState({ currentCanvasId: 'cache' });
    renderInSession(<UnavailableCanvas />, session);
    expect(screen.getByRole('status').textContent).toContain("This subsystem's file isn't loaded.");
  });
});
