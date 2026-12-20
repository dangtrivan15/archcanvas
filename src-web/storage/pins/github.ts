// Reads a pinned project folder from GitHub: file listing, file bytes, and the newest commit.
// Platform-neutral: it only needs an injected `fetch`.
import { PinError, describePin, type Pin, type PinTarget } from './pin';
import { MAIN_PATH, PROJECT_API_VERSION, PROJECT_FOLDER, isProjectManifest } from '../../core/projectFolder';

export interface GitHubDeps {
  fetch: typeof fetch;
  token?: string;
}

/** `path` is relative to the copy root, e.g. `archcanvas/main.yaml`. */
export interface RemoteFile {
  path: string;
  sha: string;
  size: number;
}

export const MAX_FILES = 500;
export const MAX_BYTES = 20 * 1024 * 1024;
/** Folder fetches allowed inside `archcanvas/` when a tree is too big to list in one request. */
export const MAX_DIRS = 100;
/** Folder nesting allowed inside `archcanvas/` in that walk. */
export const MAX_DEPTH = 32;

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';
const SYMLINK = '120000';
const SUBMODULE = '160000';

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
}

interface TreeResponse {
  sha: string;
  tree: TreeEntry[];
  truncated: boolean;
}

function apiHeaders(
  deps: GitHubDeps,
  accept = 'application/vnd.github+json',
): Record<string, string> {
  const headers: Record<string, string> = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
  if (deps.token) headers.Authorization = `Bearer ${deps.token}`;
  return headers;
}

/** `headers: null` sends a bare request (the raw host never receives credentials). */
async function send(
  url: string,
  label: string,
  deps: GitHubDeps,
  headers: Record<string, string> | null = apiHeaders(deps),
): Promise<Response> {
  try {
    return await deps.fetch(url, headers ? { headers } : undefined);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new PinError(
      'network',
      `${label}: could not reach GitHub (${detail}); check the connection and try again`,
    );
  }
}

function resetTime(res: Response): string {
  const seconds = Number(res.headers.get('x-ratelimit-reset'));
  if (!Number.isFinite(seconds) || seconds <= 0) return 'later';
  const at = new Date(seconds * 1000);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/**
 * The error for a response that is not OK and not a case the caller handles itself. Messages say what
 * went wrong; the CLI and the web app each add what to do about a missing token or a rate limit.
 */
function failure(res: Response, label: string, owner: string): PinError {
  if (res.status === 401) {
    return new PinError(
      'token-refused',
      `${label}: the token for ${owner} was refused; check it or create a new one`,
      owner,
    );
  }
  if (
    (res.status === 403 || res.status === 429) &&
    res.headers.get('x-ratelimit-remaining') === '0'
  ) {
    return new PinError('rate-limited', `${label}: GitHub rate limit reached; try again after ${resetTime(res)}`);
  }
  return new PinError('network', `${label}: GitHub answered ${res.status}; try again later`);
}

async function getJson<T>(url: string, label: string, owner: string, deps: GitHubDeps): Promise<T> {
  const res = await send(url, label, deps);
  if (!res.ok) throw failure(res, label, owner);
  return (await res.json()) as T;
}

/** The repository's metadata; throws needs-token or not-found when it cannot be seen. */
async function repoInfo(
  target: PinTarget,
  label: string,
  deps: GitHubDeps,
): Promise<{ default_branch: string }> {
  const url = `${API}/repos/${target.owner}/${target.repo}`;
  const res = await send(url, label, deps);
  if (res.ok) return (await res.json()) as { default_branch: string };
  if (res.status !== 404) throw failure(res, label, target.owner);
  if (deps.token) {
    throw new PinError(
      'not-found',
      `${label}: ${target.git} was not found, or the token can't read it; check the owner and repository name, and what the token can access`,
    );
  }
  throw new PinError('needs-token', `${label}: ${target.git} is private, or does not exist`, target.owner);
}

async function getTree(
  pin: Pin,
  label: string,
  deps: GitHubDeps,
  recursive: boolean,
): Promise<TreeResponse> {
  const url = `${API}/repos/${pin.owner}/${pin.repo}/git/trees/${pin.rev.toLowerCase()}${recursive ? '?recursive=1' : ''}`;
  const res = await send(url, label, deps);
  if (res.ok) return (await res.json()) as TreeResponse;
  if (res.status !== 404 && res.status !== 422) throw failure(res, label, pin.owner);
  await repoInfo(pin, label, deps);
  throw new PinError(
    'rev-not-found',
    `${label}: commit ${pin.rev.slice(0, 7)} was not found in ${pin.git}; was the commit pushed?`,
  );
}

/** Entries on the way to the project folder and everything inside it, fetched one folder at a time. */
async function walk(
  pin: Pin,
  label: string,
  deps: GitHubDeps,
  segments: string[],
): Promise<TreeEntry[]> {
  const found: TreeEntry[] = [];
  let tree = await getTree(pin, label, deps, false);
  let prefix = '';
  for (const segment of segments) {
    const entry = tree.tree.find((e) => e.path === segment);
    if (!entry) return found;
    prefix = prefix ? `${prefix}/${segment}` : segment;
    found.push({ ...entry, path: prefix });
    if (entry.type !== 'tree') return found;
    tree = await getJson<TreeResponse>(
      `${API}/repos/${pin.owner}/${pin.repo}/git/trees/${entry.sha}`,
      label,
      pin.owner,
      deps,
    );
  }
  let fileCount = 0;
  let dirCount = 0;
  const visit = async (current: TreeResponse, dir: string, depth: number): Promise<void> => {
    for (const entry of current.tree) {
      const path = `${dir}/${entry.path}`;
      found.push({ ...entry, path });
      if (entry.type !== 'tree') {
        fileCount += 1;
        if (fileCount > MAX_FILES) {
          throw new PinError('too-large', `${label}: the project has more than ${MAX_FILES} files`);
        }
        continue;
      }
      if (depth === 0 && entry.path === 'vendor') continue;
      if (depth + 1 > MAX_DEPTH) {
        throw new PinError(
          'too-large',
          `${label}: the project has folders nested deeper than ${MAX_DEPTH} levels`,
        );
      }
      dirCount += 1;
      if (dirCount > MAX_DIRS) {
        throw new PinError('too-large', `${label}: the project has more than ${MAX_DIRS} folders`);
      }
      const sub = await getJson<TreeResponse>(
        `${API}/repos/${pin.owner}/${pin.repo}/git/trees/${entry.sha}`,
        label,
        pin.owner,
        deps,
      );
      await visit(sub, path, depth + 1);
    }
  };
  await visit(tree, prefix, 0);
  return found;
}

function isUnsupported(entry: TreeEntry): boolean {
  return entry.mode === SYMLINK || entry.mode === SUBMODULE || entry.type === 'commit';
}

/** The files of `<path>/archcanvas/**` except `vendor/`, relative to the copy root. */
export async function listProjectFiles(pin: Pin, deps: GitHubDeps): Promise<RemoteFile[]> {
  const label = describePin(pin);
  const segments = [...(pin.path ? pin.path.split('/') : []), PROJECT_FOLDER];
  const recursive = await getTree(pin, label, deps, true);
  const entries = recursive.truncated ? await walk(pin, label, deps, segments) : recursive.tree;
  const byPath = new Map(entries.map((e) => [e.path, e]));

  let on = '';
  for (const segment of segments) {
    on = on ? `${on}/${segment}` : segment;
    const entry = byPath.get(on);
    const isProjectDir = segment === PROJECT_FOLDER && on === segments.join('/');
    if (entry && isUnsupported(entry)) {
      throw new PinError(
        'unsupported-entry',
        `${label}: ${on} is a ${entry.mode === SYMLINK ? 'symlink' : 'submodule'}, which is not supported`,
      );
    }
    if (!entry || entry.type !== 'tree') {
      throw new PinError(
        'path-not-found',
        isProjectDir
          ? `${label}: no ArchCanvas project at ${pin.path || '/'} (it has no ${PROJECT_FOLDER}/main.yaml)`
          : `${label}: ${on} is not a folder in ${pin.git} at ${pin.rev.slice(0, 7)}`,
      );
    }
  }

  const base = `${segments.join('/')}/`;
  const strip = pin.path ? pin.path.length + 1 : 0;
  const files: RemoteFile[] = [];
  let bytes = 0;
  for (const entry of entries) {
    if (
      !entry.path.startsWith(base) ||
      entry.path.startsWith(`${base}vendor/`) ||
      entry.path === `${base}vendor`
    )
      continue;
    if (isUnsupported(entry)) {
      throw new PinError(
        'unsupported-entry',
        `${label}: ${entry.path} is a ${entry.mode === SYMLINK ? 'symlink' : 'submodule'}, which is not supported`,
      );
    }
    if (entry.type !== 'blob') continue;
    files.push({ path: entry.path.slice(strip), sha: entry.sha, size: entry.size ?? 0 });
    bytes += entry.size ?? 0;
    if (files.length > MAX_FILES) {
      throw new PinError('too-large', `${label}: the project has more than ${MAX_FILES} files`);
    }
    if (bytes > MAX_BYTES) {
      throw new PinError(
        'too-large',
        `${label}: the project is larger than ${MAX_BYTES / (1024 * 1024)} MB`,
      );
    }
  }
  if (!files.some((f) => f.path === `${PROJECT_FOLDER}/main.yaml`)) {
    throw new PinError(
      'path-not-found',
      `${label}: no ArchCanvas project at ${pin.path || '/'} (it has no ${PROJECT_FOLDER}/main.yaml)`,
    );
  }
  return files;
}

/** Without a token the file comes from the raw host (public repositories); with one, from the blob API. */
export async function downloadFile(
  pin: Pin,
  file: RemoteFile,
  deps: GitHubDeps,
): Promise<Uint8Array> {
  const label = describePin(pin);
  let res: Response;
  if (deps.token) {
    const url = `${API}/repos/${pin.owner}/${pin.repo}/git/blobs/${file.sha}`;
    res = await send(url, label, deps, apiHeaders(deps, 'application/vnd.github.raw+json'));
  } else {
    const repoPath = [...(pin.path ? pin.path.split('/') : []), ...file.path.split('/')]
      .map(encodeURIComponent)
      .join('/');
    res = await send(
      `${RAW}/${pin.owner}/${pin.repo}/${pin.rev.toLowerCase()}/${repoPath}`,
      label,
      deps,
      null,
    );
  }
  if (!res.ok) throw failure(res, `${label}: ${file.path}`, pin.owner);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (file.path === MAIN_PATH && !isProjectManifest(new TextDecoder().decode(bytes))) {
    throw new PinError(
      'path-not-found',
      `${label}: no ArchCanvas project at ${pin.path || '/'} (its ${MAIN_PATH} has no "apiVersion: ${PROJECT_API_VERSION}" line)`,
    );
  }
  return bytes;
}

/** The head of the repository's default branch. */
export async function latestCommit(
  target: PinTarget,
  deps: GitHubDeps,
): Promise<{ sha: string; branch: string }> {
  const label = target.git;
  const { default_branch: branch } = await repoInfo(target, label, deps);
  const { sha } = await getJson<{ sha: string }>(
    `${API}/repos/${target.owner}/${target.repo}/commits/${encodeURIComponent(branch)}`,
    label,
    target.owner,
    deps,
  );
  return { sha, branch };
}
