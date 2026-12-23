import { defaultSession } from '@/session/bridge';
import { sourceWritable, type EditGate } from '@/session/session';
import { useFileStore } from './fileStore';

export type { EditGate, EditRefusal } from '@/session/session';

// The answers here are the session's (`Session.canEdit`). These forms reach the default session, for code that
// predates sessions; it moves to `session.canEdit()`.

/** False when the project's source can't be written. No project means writable. Read at the moment of use, never cached. */
export function projectWritable(): boolean {
  return defaultSession().canEdit().ok;
}

/** The same answer for the session in context (`useFileStore` reads the provider's), for components. */
export function useProjectWritable(): boolean {
  return useFileStore((s) => sourceWritable(s.source));
}

/** The one question every edit asks: the default session's `canEdit(canvasId)`. */
export function canEdit(canvasId: string): EditGate {
  return defaultSession().canEdit(canvasId);
}
