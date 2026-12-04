import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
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
  const key = base.fs.getPath() ?? base.fs.getName();
  if (!isTauriRuntime() && 'getRootHandle' in base.fs) {
    // Recent projects finds a web folder by the handle stored under its key.
    const { storeHandle } = await import('@/platform/handleStore');
    await storeHandle(key, (base.fs as unknown as { getRootHandle(): FileSystemDirectoryHandle }).getRootHandle());
  }
  await useFileStore.getState().openRecent(key);
}

/** The web picker is the only way to choose a different folder for a base. */
export function canChangeBaseFolder(): boolean {
  const { baseName } = useBaseStore.getState();
  return !!baseName && !isTauriRuntime() && isDirectoryPickerSupported();
}

export async function changeBaseFolder(): Promise<void> {
  const { baseName } = useBaseStore.getState();
  if (!baseName) return;
  await useBaseStore.getState().chooseFolder(baseName);
}
