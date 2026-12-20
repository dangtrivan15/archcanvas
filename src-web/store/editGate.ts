import { useFileStore } from './fileStore';
import { useDiskSyncStore } from './diskSyncStore';

export type EditRefusal = 'project-view-only' | 'canvas-unreadable';

const writable = (source: ReturnType<typeof useFileStore.getState>['source']) => !source || source.capabilities.write;

/** False when the project's source can't be written. No project means writable. Read at the moment of use, never cached. */
export function projectWritable(): boolean {
  return writable(useFileStore.getState().source);
}

/** The same answer as `projectWritable`, for components. */
export function useProjectWritable(): boolean {
  return useFileStore((s) => writable(s.source));
}

/** The one question every edit asks. The project reason comes first: an unreadable canvas is moot in a view-only project. */
export function canEdit(canvasId: string): { ok: true } | { ok: false; reason: EditRefusal } {
  if (!projectWritable()) return { ok: false, reason: 'project-view-only' };
  if (useDiskSyncStore.getState().readOnly.has(canvasId)) return { ok: false, reason: 'canvas-unreadable' };
  return { ok: true };
}
