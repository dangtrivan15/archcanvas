import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { baseHandleKey, openBaseKey, declaredPathStaysInside } from '@/platform/baseOpener';
import { isDirectoryPickerSupported, isTauriRuntime } from '@/platform/filePicker';

/** The base this project extends directly: the last of the chain. Undefined until its filesystem is known. */
export function immediateBase() {
  const { chain, status } = useBaseStore.getState();
  return status === 'ready' ? chain[chain.length - 1] : undefined;
}

/** Opens the immediate base as the project, the way Recent projects opens a folder (a new window or tab). */
export async function openBaseProject(): Promise<void> {
  const base = immediateBase();
  if (!base) return;
  let key = base.fs.getPath() ?? base.fs.getName();
  if (!isTauriRuntime() && 'getRootHandle' in base.fs) {
    // A web folder is found by the handle stored under its key. That key never lives in
    // Recent projects' key space: a Recent entry with the same folder name must keep its own handle.
    const openedFs = useFileStore.getState().fs;
    const openedKey = openedFs ? (openedFs.getPath() ?? openedFs.getName()) : '';
    const { baseName } = useBaseStore.getState();
    try {
      const { getHandle, storeHandle } = await import('@/platform/handleStore');
      const own = baseName ? baseHandleKey(openedKey, baseName) : undefined;
      if (own && (await getHandle(own))) {
        key = own;
      } else {
        key = openBaseKey(openedKey, base.name);
        await storeHandle(key, (base.fs as unknown as { getRootHandle(): FileSystemDirectoryHandle }).getRootHandle());
      }
    } catch (err) {
      // IndexedDB unavailable. The bare folder name is a Recent projects key, which may be
      // another project with the same name, so nothing is opened.
      console.error('[baseCommands] Failed to open the base project:', err);
      useFileStore.setState({ error: 'Failed to open the base project.' });
      return;
    }
  }
  await useFileStore.getState().openRecent(key);
}

/** The web picker is the only way to choose a different folder for a base. */
export function canChangeBaseFolder(): boolean {
  const { baseName, declaredPath } = useBaseStore.getState();
  // A path inside the opened folder is resolved before any stored handle, so choosing a folder would change nothing.
  if (declaredPath !== undefined && declaredPathStaysInside(declaredPath)) return false;
  return !!baseName && !isTauriRuntime() && isDirectoryPickerSupported();
}

export async function changeBaseFolder(): Promise<void> {
  const { baseName } = useBaseStore.getState();
  if (!baseName) return;
  await useBaseStore.getState().chooseFolder(baseName);
}
