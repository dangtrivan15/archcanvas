import { declaredBaseEntry } from '@/store/baseStore';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { PinError, gitHubTreeUrl, parsePin } from '@/storage/pins/pin';
import { updatePin } from '@/storage/pins/updatePin';
import type { EnsureDeps } from '@/storage/pins/ensurePin';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { NEEDS_CONNECTION, isOnline } from '@/store/connectivityStore';
import { reasonOf } from '@/storage/errorText';
import type { Session } from '@/session/session';

/** The git pins this project declares itself under `projects:` of its own main.yaml. */
export function ownPins(session: Session): { name: string; entry: unknown }[] {
  const declared = (session.file.getState().project?.root?.data as { projects?: Record<string, unknown> | null } | undefined)
    ?.projects;
  if (!declared || typeof declared !== 'object') return [];
  return Object.entries(declared)
    .filter(([, entry]) => typeof entry === 'object' && entry !== null && typeof (entry as { git?: unknown }).git === 'string')
    .map(([name, entry]) => ({ name, entry }));
}

const UNSAVED = 'Save your changes first: Update writes main.yaml on disk.';

/** Update stopped because the project has unsaved edits. */
class UnsavedEdits extends Error {}

function reportError(session: Session, err: unknown): void {
  const shown = err instanceof UnsavedEdits || (err instanceof Error && err.name === 'PinError');
  session.pinAction.getState().setError(shown ? (err as Error).message : reasonOf(err));
}

/**
 * The web app never holds a GitHub token, so a repository GitHub hides without one is moved with the CLI, which
 * also has a higher rate limit when signed in; the app reloads main.yaml when the CLI rewrites it.
 */
function withCliHint(err: unknown, name: string): unknown {
  if (!(err instanceof PinError)) return err;
  const run = `run archcanvas update ${name} in this project's folder`;
  if (err.kind === 'needs-token') return new PinError(err.kind, `${err.message}. If it's private, ${run}.`, err.owner);
  if (err.kind === 'rate-limited') {
    return new PinError(err.kind, `${err.message}; or, with your gh login or GH_TOKEN, ${run}`, err.owner);
  }
  return err;
}

/**
 * Moves the pin `name` to the head of its repository's default branch, then reloads the project
 * from the rewritten main.yaml, so the base store downloads the new commit and the base follows.
 * Refused while any canvas has unsaved edits, checked again right before main.yaml is written.
 */
export async function updatePinnedProject(session: Session, name: string): Promise<void> {
  const { fs } = session.file.getState();
  if (!fs) return;
  session.pinAction.getState().dismiss();
  if (!session.canEdit().ok) {
    session.pinAction.getState().setError(VIEW_ONLY_TEXT);
    return;
  }
  if (!isOnline()) {
    session.pinAction.getState().setError(NEEDS_CONNECTION);
    return;
  }
  const unsaved = () => session.file.getState().dirtyCanvases.size > 0;
  if (unsaved()) {
    session.pinAction.getState().setError(UNSAVED);
    return;
  }
  const deps: EnsureDeps = {
    fetch: ((input, init) => globalThis.fetch(input, init)) as typeof fetch,
    tokenFor: async () => undefined,
  };
  try {
    const result = await updatePin(fs, name, deps, {
      download: false,
      explain: (e) => withCliHint(e, name),
      beforeWrite() {
        if (unsaved()) throw new UnsavedEdits(UNSAVED);
      },
    });
    if (result.changed) {
      const content = await fs.readFile(MAIN_CANVAS_FILE);
      await session.diskSync.getState().applyBatch([{ path: MAIN_CANVAS_FILE, content }], fs);
    } else {
      await session.base.getState().load();
    }
  } catch (err) {
    reportError(session, err);
  }
}

/** Opens the base project's folder at its pinned commit on GitHub in a new tab. */
export function viewBaseOnGitHub(session: Session, open: (url: string) => void): void {
  const project = session.file.getState().project;
  if (!project?.extends) return;
  try {
    const pin = parsePin(project.extends, declaredBaseEntry(project));
    open(gitHubTreeUrl(pin));
  } catch (err) {
    reportError(session, err);
  }
}
