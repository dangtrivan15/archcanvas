/**
 * A node's corner icons are buttons marked with what they open. The canvas's node-click handler
 * reads the mark from the click's target, so the icons carry no handlers of their own.
 */
export type BadgeKind = 'notes' | 'codeRefs' | 'children';

const KINDS: readonly string[] = ['notes', 'codeRefs', 'children'] satisfies BadgeKind[];

/** The corner icon a click landed on, or null when it landed elsewhere on the node. */
export function badgeKindAt(target: EventTarget | null): BadgeKind | null {
  if (!(target instanceof Element)) return null;
  const kind = target.closest('[data-badge]')?.getAttribute('data-badge');
  return kind && KINDS.includes(kind) ? (kind as BadgeKind) : null;
}
