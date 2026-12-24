import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { expect, onTestFinished } from 'vitest';
import { createSession, SessionProvider, type Session } from '@/session';
import { CurrentSessionProvider } from '@/shell/CurrentSessionProvider';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource } from '@/platform/projectSource';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { serializeCanvas } from '@/storage/yamlCodec';

export interface TestSessionOptions {
  /** How the session opens the projects a project extends. */
  openBase?: ProjectOpener;
}

/**
 * A new session for one test. Call it in a test or a `beforeEach`: it is disposed when the test
 * finishes, after the file's `afterEach` hooks, so nothing it started outlives the test. Its stores
 * keep their last state. Outside a test it throws; a session shared by several tests is made with
 * `createSession()` and disposed by the test file.
 */
export function createTestSession(opts: TestSessionOptions = {}): Session {
  const session = createSession();
  onTestFinished(() => session.dispose());
  if (opts.openBase) session.base.getState().setOpenerOverride(opts.openBase);
  return session;
}

/** A project's files: a path's YAML text, or canvas data written as YAML. */
export type ProjectFiles = Record<string, string | object>;

export interface OpenOptions {
  /** The folder's name. */
  name?: string;
  /** Open it as a view-only copy instead of a writable folder. */
  viewOnly?: boolean;
}

/**
 * Opens `project` in `session` and checks that it loaded: a setup that quietly failed to open would
 * let later checks pass for the wrong reason. `project` is the files of a new in-memory folder, or
 * the folder itself. Returns the folder, for tests that change files on disk afterwards. A test of
 * an open that fails calls `openProject` itself.
 */
export async function openInSession(
  session: Session,
  project: ProjectFiles | InMemoryFileSystem,
  opts: OpenOptions = {},
): Promise<InMemoryFileSystem> {
  const fs = project instanceof InMemoryFileSystem ? project : seeded(project, opts.name);
  await session.file.getState().openProject(opts.viewOnly ? snapshotSource(fs, fs.getName(), 'a test copy') : memorySource(fs));
  const { status, error } = session.file.getState();
  expect(status, error ?? undefined).toBe('loaded');
  return fs;
}

function seeded(files: ProjectFiles, name?: string): InMemoryFileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed(Object.fromEntries(Object.entries(files).map(([path, f]) => [path, typeof f === 'string' ? f : serializeCanvas(f as never)])));
  return fs;
}

/** A wrapper for `render` / `renderHook` that puts `session` in context. */
export function wrapperFor(session: Session) {
  return ({ children }: { children: ReactNode }) => <SessionProvider session={session}>{children}</SessionProvider>;
}

/** Renders `ui` under `session`. The session is required: a default would be a second session the test never set up. */
export function renderInSession(ui: ReactElement, session: Session): RenderResult {
  return render(ui, { wrapper: wrapperFor(session) });
}

/**
 * Renders `ui` as the website does: under its current session, and under each session an open replaces it
 * with. For shell tests (SHELL_TESTS), whose opens swap the website's session; any other test renders in a
 * session it made, with `renderInSession`.
 */
export function renderInShell(ui: ReactElement): RenderResult {
  return render(ui, { wrapper: CurrentSessionProvider });
}
