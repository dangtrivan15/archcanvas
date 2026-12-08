/** Thrown when a FileSystem path would leave the project root, by its name or through a symlink. */
export class PathEscapeError extends Error {
  constructor(path: string, via?: 'symlink') {
    super(`Path escapes the project root${via ? ' through a symlink' : ''}: ${path}`);
    this.name = 'PathEscapeError';
  }
}

/**
 * Checks a FileSystem path and returns it cleaned (empty and `.` segments dropped).
 * FileSystem paths are relative to the project root with `/` separators; anything
 * absolute, containing `\`, or containing a `..` segment is refused.
 */
export function normalizeInsideRoot(path: string): string {
  if (path.startsWith('/') || path.includes('\\') || /^[A-Za-z]:/.test(path)) {
    throw new PathEscapeError(path);
  }
  const segments = path.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) throw new PathEscapeError(path);
  return segments.join('/');
}
