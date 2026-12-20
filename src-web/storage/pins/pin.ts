import { projectPath } from '../../core/projectFolder';
// A `projects:` entry declares a git pin: a GitHub repository, a folder inside it, and the commit it is read at.

export type PinErrorKind =
  | 'invalid'
  | 'no-rev'
  | 'not-found'
  | 'needs-token'
  | 'token-refused'
  | 'rev-not-found'
  | 'path-not-found'
  | 'unsupported-entry'
  | 'too-large'
  | 'rate-limited'
  | 'integrity'
  | 'network'
  | 'write-failed'
  /** A view-only session found the base's vendored copy missing or damaged, and never downloads. */
  | 'not-saved';

export class PinError extends Error {
  constructor(
    readonly kind: PinErrorKind,
    message: string,
    readonly owner?: string,
  ) {
    super(message);
    this.name = 'PinError';
  }
}

export interface PinTarget {
  name: string;
  /** The repository URL as written, without a `.git` suffix or trailing `/`. */
  git: string;
  owner: string;
  repo: string;
  /** Folder inside the repo, counted from its root; '' is the root. */
  path: string;
}

export interface Pin extends PinTarget {
  /** A full 40-character commit id. */
  rev: string;
}

const GITHUB_URL = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;
const FULL_REV = /^[0-9a-fA-F]{40}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalisePath(name: string, raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  const bad = new PinError(
    'invalid',
    `projects.${name}: path must be a folder inside the repo: relative, without '..' or a leading '/'`,
  );
  if (typeof raw !== 'string') throw bad;
  if (raw.includes('\\') || raw.startsWith('/') || DRIVE_PREFIX.test(raw)) throw bad;
  const segments = raw.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) throw bad;
  return segments.join('/');
}

/** Parses a `projects:` entry without requiring `rev`. Throws PinError('invalid'). */
export function parsePinTarget(name: string, entry: unknown): PinTarget {
  if (!isRecord(entry)) {
    throw new PinError('invalid', `projects.${name} must be a mapping with git: and rev:`);
  }
  if (entry.git === undefined || entry.git === null) {
    if (entry.path !== undefined) {
      throw new PinError(
        'invalid',
        `projects.${name}: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported).`,
      );
    }
    throw new PinError('invalid', `projects.${name} needs git: https://github.com/<owner>/<repo>`);
  }
  const match = typeof entry.git === 'string' ? GITHUB_URL.exec(entry.git) : null;
  if (!match || match[1] === '.' || match[2] === '.' || match[2] === '..') {
    throw new PinError(
      'invalid',
      `projects.${name}: only GitHub repositories are supported: git: https://github.com/<owner>/<repo>`,
    );
  }
  const [, owner, repo] = match!;
  return {
    name,
    git: `https://github.com/${owner}/${repo}`,
    owner,
    repo,
    path: normalisePath(name, entry.path),
  };
}

/** Parses a `projects:` entry. Throws PinError('invalid') or PinError('no-rev'). */
export function parsePin(name: string, entry: unknown): Pin {
  const target = parsePinTarget(name, entry);
  const rev = (entry as Record<string, unknown>).rev;
  if (rev === undefined || rev === null) {
    throw new PinError('no-rev', `projects.${name} has no rev yet: run 'archcanvas update ${name}', or use Update in the app`);
  }
  if (typeof rev !== 'string' || !FULL_REV.test(rev)) {
    throw new PinError('invalid', `projects.${name}: rev must be a full 40-character commit id`);
  }
  return { ...target, rev };
}

/** Where the pin's copy lives, relative to the opened project's root. */
export function copyDir(pin: Pin): string {
  const base = projectPath(`vendor/github.com/${pin.owner.toLowerCase()}/${pin.repo.toLowerCase()}/${pin.rev.toLowerCase()}`);
  return pin.path ? `${base}/${pin.path}` : base;
}

export function describePin(pin: Pin): string {
  return `${pin.git}@${pin.rev.slice(0, 7)}${pin.path ? `/${pin.path}` : ''}`;
}

export function gitHubTreeUrl(pin: Pin): string {
  return `${pin.git}/tree/${pin.rev}${pin.path ? `/${pin.path}` : ''}`;
}
