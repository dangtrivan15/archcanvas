import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { stringify } from 'yaml';
import { useSession, type Session } from '@/session';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { NOT_A_PROJECT_TEXT } from '@/platform/projectSource';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { createTestSession, openInSession, renderInSession, wrapperFor } from '../../helpers/session';

const M = 'archcanvas/main.yaml';
const main = (extra: Record<string, unknown> = {}) => ({
  apiVersion: 'archcanvas/v1',
  project: { name: 'Helper' },
  nodes: [{ id: 'api', type: 'compute/service' }],
  ...extra,
});

describe('createTestSession', () => {
  let outside: unknown;
  beforeAll(() => {
    try {
      createTestSession();
    } catch (err) {
      outside = err;
    }
  });

  it('throws outside a test, so no session is shared by several tests', () => {
    expect(String(outside)).toMatch(/onTestFinished/);
  });

  describe('dispose', () => {
    let first: Session | undefined;
    afterEach(() => {
      // Disposed after the file's afterEach hooks, so they may still read and reset the session.
      if (first) expect(first.disposed).toBe(false);
    });

    it('makes a live session for this test', () => {
      first = createTestSession();
      expect(first.disposed).toBe(false);
    });

    it('has disposed the session the test before made', () => {
      expect(first!.disposed).toBe(true);
      first = undefined;
    });
  });

  it('gives the base store its opener', async () => {
    const core = new InMemoryFileSystem('core');
    core.seed({ [M]: stringify({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [{ id: 'db', type: 'data/database' }] }) });
    const openBase = vi.fn(async () => core);
    const session = createTestSession({ openBase });

    await openInSession(session, { [M]: main({ extends: 'core', projects: { core: { path: 'core' } } }) });

    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    expect(openBase).toHaveBeenCalledTimes(1);
    expect(openBase.mock.calls[0]).toEqual([expect.objectContaining({ name: 'core' })]);
  });
});

describe('openInSession', () => {
  it('opens a one-canvas project, given canvas data, as a writable folder', async () => {
    const session = createTestSession();
    const fs = await openInSession(session, { [M]: main() }, { name: 'Named' });

    expect(fs.getName()).toBe('Named');
    expect(session.file.getState().status).toBe('loaded');
    expect(session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.map((n) => n.id)).toEqual(['api']);
    expect(session.canEdit().ok).toBe(true);
  });

  it('opens YAML text, or a folder it is given', async () => {
    const session = createTestSession();
    const folder = new InMemoryFileSystem('given');
    folder.seed({ [M]: stringify(main()) });

    expect(await openInSession(session, folder)).toBe(folder);
    expect(session.file.getState().status).toBe('loaded');
  });

  it('opens a view-only copy with viewOnly', async () => {
    const session = createTestSession();
    await openInSession(session, { [M]: main() }, { viewOnly: true });

    expect(session.file.getState().status).toBe('loaded');
    expect(session.canEdit().ok).toBe(false);
  });

  it("fails with the store's error when the project doesn't load", async () => {
    const session = createTestSession();
    await expect(openInSession(session, { [M]: 'name: not a project\n' })).rejects.toThrow(NOT_A_PROJECT_TEXT);
  });
});

describe('rendering in a session', () => {
  it('renderInSession puts the session in context', () => {
    const session = createTestSession();
    let seen: Session | undefined;
    function Probe() {
      seen = useSession();
      return null;
    }
    renderInSession(<Probe />, session);
    expect(seen).toBe(session);
  });

  it('wrapperFor puts the session in context for renderHook', () => {
    const session = createTestSession();
    const { result } = renderHook(() => useSession(), { wrapper: wrapperFor(session) });
    expect(result.current).toBe(session);
  });
});
