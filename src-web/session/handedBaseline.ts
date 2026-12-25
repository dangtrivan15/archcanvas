import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { readOnlyFileSystem } from '@/platform/readOnlyFileSystem';
import { readFilesBaseline } from '@/core/diff/gitBaseline';
import { loadResolvedProject, type ProjectOpener } from '@/storage/extendsResolver';
import { createPinOpener } from '@/storage/pins/opener';
import { PinError, copyDir, parsePin } from '@/storage/pins/pin';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { BeforeBase } from '@/store/combinedCanvas';
import type { Canvas } from '@/types';
import { refreshDiffAvailability } from './gitDiff';
import type { Session } from './session';

/** One counter per session: a result that arrives after a later call, or after dispose, is dropped. */
const generations = new WeakMap<Session, number>();

const NO_NETWORK: typeof fetch = () => Promise.reject(new Error('A handed baseline never downloads.'));

/**
 * The base the baseline was vendored with, read from the baseline's own files like the base store
 * reads the open project's. A baseline that declares none, or has no saved copy, has no base.
 */
async function loadBaselineBase(
  files: Readonly<Record<string, string>>,
  root: Canvas | undefined,
): Promise<{ base?: BeforeBase; failed?: string }> {
  const { extends: name, projects } = (root ?? {}) as { extends?: string; projects?: Record<string, unknown> | null };
  if (typeof name !== 'string' || !projects || !Object.hasOwn(projects, name)) return {};

  const fs = new InMemoryFileSystem('baseline');
  fs.seed({ ...files });
  const readOnly = readOnlyFileSystem(fs);
  const open = createPinOpener(readOnly, { fetch: NO_NETWORK, tokenFor: async () => undefined, mayDownload: false });
  const opener: ProjectOpener = (p) => open(p);
  try {
    const baseFs = await opener({ name, entry: projects[name], from: readOnly });
    const view = await loadResolvedProject(baseFs, opener);
    const canvases = new Map<string, Canvas>();
    for (const [id, c] of view.project.canvases) canvases.set(id, c.data);
    return { base: { name, canvases } };
  } catch (err) {
    if (err instanceof PinError && err.kind === 'not-saved') {
      // No copy at all is no vendored base; a copy that is there but not intact is a damaged one.
      const dir = `${copyDir(parsePin(name, projects[name]))}/`;
      if (!Object.keys(files).some((path) => path.startsWith(dir))) return {};
      return { failed: `The saved copy of '${name}' in the baseline is damaged or incomplete.` };
    }
    return { failed: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Sets (or with `null` removes) the baseline the diff overlay compares with. It never turns the
 * overlay on; one that is already on recomputes against the new baseline. A baseline whose base was
 * vendored with it is combined with that base. Without a saved copy the session's base is used; any
 * other failure to read the copy is returned as `baseFailed`.
 */
export async function setHandedBaseline(
  session: Session,
  files: Readonly<Record<string, string>> | null,
): Promise<{ baseFailed?: string }> {
  const mine = (generations.get(session) ?? 0) + 1;
  generations.set(session, mine);
  const diff = session.diff.getState();

  if (files === null) {
    diff.setHanded(null);
    if (diff.enabled && diff.baseRef === 'baseline') diff.disable();
    await refreshDiffAvailability(session);
    return {};
  }

  const { canvases } = readFilesBaseline(files);
  const { base, failed } = await loadBaselineBase(files, canvases.get(ROOT_CANVAS_KEY));
  if (session.disposed || generations.get(session) !== mine) return {};

  const current = session.diff.getState();
  current.setHanded({ canvases, base });
  current.setAvailable(true);
  if (current.enabled) current.computeFromCanvases(canvases, 'baseline', base);
  return failed === undefined ? {} : { baseFailed: failed };
}
