/** Thrown when a FileSystem path would leave the project root by its name. */
export class PathEscapeError extends Error {
  constructor(path: string) {
    super(`Path escapes the project root: ${path}`);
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

/**
 * Thrown for a path at or under a symbolic link below the project root. ArchCanvas never follows
 * such a link, as browsers never do, so the path counts as missing (`code` is ENOENT) and nothing
 * is written or deleted through it. `link` is the link's path from the root.
 */
export class LinkNotFollowedError extends Error {
  readonly code = 'ENOENT';
  readonly link: string;
  constructor(link: string) {
    super(`${link} is a symbolic link, which ArchCanvas does not follow`);
    this.name = 'LinkNotFollowedError';
    this.link = link;
  }
}
