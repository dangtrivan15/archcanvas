import { LinkNotFollowedError } from '@/platform/pathGuard';

/** First line of `text`, trimmed. */
export function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0].trim();
}

/**
 * Short, machine-independent reason for an I/O failure: the link for a path under a symbolic
 * link (it would otherwise read as a plain "not found"), "not found" for ENOENT, otherwise the
 * first line of the message with absolute paths removed.
 */
export function reasonOf(err: unknown): string {
  if (err instanceof LinkNotFollowedError) return err.message;
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'ENOENT') return 'not found';
  const msg = err instanceof Error ? err.message : String(err);
  return firstLine(msg).replace(/(?<=^|[\s'"(])(?:[A-Za-z]:)?[\\/][^\s'"`:,;)]*/g, '<path>');
}

/** One line per YAML parser error (its first line), joined with `; `. */
export function yamlErrorsText(errors: readonly { message: string }[]): string {
  return errors.map((e) => firstLine(e.message)).join('; ');
}

/** `text` as a sentence: a period is added when it has no terminal punctuation. */
export function asSentence(text: string): string {
  const trimmed = text.trimEnd();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
