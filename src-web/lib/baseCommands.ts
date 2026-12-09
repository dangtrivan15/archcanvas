import { useFileStore } from '@/store/fileStore';
import { usePinActionStore } from '@/store/pinActionStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { useBaseStore, declaredBaseEntry } from '@/store/baseStore';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { gitHubTreeUrl, parsePin } from '@/storage/pins/pin';
import { updatePin } from '@/storage/pins/updatePin';
import type { EnsureDeps } from '@/storage/pins/ensurePin';
import { forgetToken, getToken } from '@/platform/githubTokens';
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

function reportError(err: unknown): void {
  usePinActionStore.getState().setError(err instanceof Error && err.name === 'PinError' ? err.message : reasonOf(err));
}

/**
 * Moves the pin `name` to the head of its repository's default branch, then reloads the project
 * from the rewritten main.yaml so the base follows at once. Refused while main.yaml has unsaved edits.
 */
export async function updatePinnedProject(name: string): Promise<void> {
  const { fs, dirtyCanvases } = useFileStore.getState();
  if (!fs) return;
  usePinActionStore.getState().dismiss();
  if (dirtyCanvases.size > 0) {
    usePinActionStore.getState().setError('Save your changes first: Update writes main.yaml on disk.');
    return;
  }
  const deps: EnsureDeps = {
    fetch: ((input, init) => globalThis.fetch(input, init)) as typeof fetch,
    // A token store that can't be read holds no token: public repositories still update.
    tokenFor: (owner) => getToken(owner).catch(() => undefined),
  };
  try {
    const result = await updatePin(fs, name, deps);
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

/** Deletes the stored GitHub token of `owner`. */
export async function forgetGitHubToken(owner: string): Promise<void> {
  try {
    await forgetToken(owner);
  } catch (err) {
    reportError(err);
  }
}
