import { sourceWritable } from '@/session/session';
import { useFileStore } from './fileStore';

export type { EditGate, EditRefusal } from '@/session/session';

/** The answer of `Session.canEdit()` for the session in context (`useFileStore` reads the provider's), for components. */
export function useProjectWritable(): boolean {
  return useFileStore((s) => sourceWritable(s.source));
}
