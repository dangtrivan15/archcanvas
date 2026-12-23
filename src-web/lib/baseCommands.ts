import { useFileStore } from '@/store/fileStore';
import { usePinActionStore } from '@/store/pinActionStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { useBaseStore, declaredBaseEntry } from '@/store/baseStore';
import { projectWritable } from '@/store/editGate';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { PinError, gitHubTreeUrl, parsePin } from '@/storage/pins/pin';
import { updatePin } from '@/storage/pins/updatePin';
import type { EnsureDeps } from '@/storage/pins/ensurePin';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { NEEDS_CONNECTION, isOnline } from '@/store/connectivityStore';
import { reasonOf } from '@/storage/errorText';

/** The git pins this project declares itself under `projects:` of its own main.yaml. */
export function ownPins(): { name: string; entry: unknown }[] {
  const declared = (useFileStore.getState().project?.root?.data as { projects?: Record<string, unknown> | null } | undefined)
    ?.projects;
  if (!declared || typeof declared !== 'object') return [];
  return Object.entries(declared)
    .filter(([, entry]) => typeof entry === 'object' && entry !== null && typeof (entry as { git?: unknown }).git === 'string')
    .map(([name, entry]) => ({ name, entry }));
}

const UNSAVED = 'Save your changes first: Update writes main.yaml on disk.';

/** Update stopped because the project has unsaved edits. */
class UnsavedEdits extends Error {}

function reportError(err: unknown): void {
  const shown = err instanceof UnsavedEdits || (err instanceof Error && err.name === 'PinError');
  usePinActionStore.getState().setError(shown ? (err as Error).message : reasonOf(err));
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
export async function updatePinnedProject(name: string): Promise<void> {
  const { fs } = useFileStore.getState();
  if (!fs) return;
  usePinActionStore.getState().dismiss();
  if (!projectWritable()) {
    usePinActionStore.getState().setError(VIEW_ONLY_TEXT);
    return;
  }
  if (!isOnline()) {
    usePinActionStore.getState().setError(NEEDS_CONNECTION);
    return;
  }
  const unsaved = () => useFileStore.getState().dirtyCanvases.size > 0;
  if (unsaved()) {
    usePinActionStore.getState().setError(UNSAVED);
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
      await useDiskSyncStore.getState().applyBatch([{ path: MAIN_CANVAS_FILE, content }], fs);
    } else {
      await useBaseStore.getState().load();
    }
  } catch (err) {
    reportError(err);
  }
}

/** Opens the base project's folder at its pinned commit on GitHub in a new tab. */
export function viewBaseOnGitHub(): void {
  const project = useFileStore.getState().project;
  if (!project?.extends) return;
  try {
    const pin = parsePin(project.extends, declaredBaseEntry(project));
    window.open(gitHubTreeUrl(pin), '_blank', 'noopener');
  } catch (err) {
    reportError(err);
  }
}
