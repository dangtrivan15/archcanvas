// An in-memory GitHub: the REST endpoints the pin client uses, answered with real Response objects.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type FakeEntry = string | Uint8Array | { symlink: string } | { submodule: string };

export interface FakeRepo {
  owner: string;
  repo: string;
  private?: boolean;
  defaultBranch?: string;
  branches?: Record<string, string>;
  /** rev -> repo path -> entry */
  commits: Record<string, Record<string, FakeEntry>>;
}

export interface FakeGitHubOptions {
  /** token -> owners whose private repositories it can read */
  tokens?: Record<string, string[]>;
  rateLimited?: boolean;
  truncateTrees?: boolean;
}

export interface FakeGitHub {
  fetch: typeof fetch;
  handle(req: Request): Promise<Response>;
  /** "<METHOD> <url>" for every GitHub request, in order. */
  requests: string[];
  /** Replaces, adds (or with null removes) a path; a replaced file keeps its listed sha, so the bytes served no longer match it. */
  edit(owner: string, repo: string, rev: string, path: string, entry: FakeEntry | null): void;
}

const GITHUB_HOSTS = new Set(['api.github.com', 'raw.githubusercontent.com']);

interface Slot {
  entry: FakeEntry;
  sha: string;
}

interface RepoState {
  def: FakeRepo;
  commits: Map<string, Map<string, Slot>>;
  blobs: Map<string, Uint8Array>;
  trees: Map<string, { rev: string; dir: string }>;
}

interface TreeRow {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

const sha1 = (data: string | Uint8Array): string => createHash('sha1').update(data).digest('hex');
const blobSha = (bytes: Uint8Array): string =>
  sha1(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]));
const bytesOf = (entry: FakeEntry): Uint8Array | null => {
  if (typeof entry === 'string') return new TextEncoder().encode(entry);
  if (entry instanceof Uint8Array) return entry;
  if ('symlink' in entry) return new TextEncoder().encode(entry.symlink);
  return null;
};
const modeOf = (entry: FakeEntry): string =>
  typeof entry === 'string' || entry instanceof Uint8Array
    ? '100644'
    : 'symlink' in entry
      ? '120000'
      : '160000';

function makeSlot(state: RepoState, entry: FakeEntry): Slot {
  const bytes = bytesOf(entry);
  if (!bytes) return { entry, sha: sha1((entry as { submodule: string }).submodule) };
  const sha = blobSha(bytes);
  state.blobs.set(sha, bytes);
  return { entry, sha };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}
const notFound = () => json({ message: 'Not Found' }, 404);

export function fakeGitHub(repos: FakeRepo[], opts: FakeGitHubOptions = {}): FakeGitHub {
  const states = new Map<string, RepoState>();
  for (const def of repos) {
    const state: RepoState = { def, commits: new Map(), blobs: new Map(), trees: new Map() };
    for (const [rev, files] of Object.entries(def.commits)) {
      const slots = new Map<string, Slot>();
      for (const [path, entry] of Object.entries(files)) slots.set(path, makeSlot(state, entry));
      state.commits.set(rev, slots);
    }
    states.set(`${def.owner}/${def.repo}`.toLowerCase(), state);
  }
  const requests: string[] = [];
  // Installed as the global fetch, the fake answers GitHub only. Any other host goes to the fetch it
  // replaced (in unit tests, the guard that refuses the community registry), unrecorded.
  const elsewhere = globalThis.fetch;

  const treeRows = (state: RepoState, rev: string, dir: string, recursive: boolean): TreeRow[] => {
    const slots = state.commits.get(rev)!;
    const prefix = dir ? `${dir}/` : '';
    const rows = new Map<string, TreeRow>();
    const addTree = (path: string) => {
      const sha = sha1(`tree:${state.def.owner}/${state.def.repo}:${rev}:${path}`);
      state.trees.set(sha, { rev, dir: path });
      rows.set(path, {
        path: recursive ? path : path.slice(prefix.length),
        mode: '040000',
        type: 'tree',
        sha,
      });
    };
    for (const [path, slot] of slots) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const segments = rest.split('/');
      if (recursive) {
        for (let i = 1; i < segments.length; i++) addTree(prefix + segments.slice(0, i).join('/'));
      } else if (segments.length > 1) {
        addTree(prefix + segments[0]);
        continue;
      }
      const bytes = bytesOf(slot.entry);
      const mode = modeOf(slot.entry);
      rows.set(path, {
        path: recursive ? path : rest,
        mode,
        type: mode === '160000' ? 'commit' : 'blob',
        sha: slot.sha,
        ...(mode === '100644' ? { size: bytes!.length } : {}),
      });
    }
    return [...rows.values()];
  };

  const handleApi = (
    req: Request,
    url: URL,
    state: RepoState | undefined,
    rest: string[],
  ): Response => {
    const auth = req.headers.get('authorization');
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (opts.rateLimited) {
      return json({ message: 'rate limit exceeded' }, 403, {
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600),
      });
    }
    if (token !== undefined && !opts.tokens?.[token])
      return json({ message: 'Bad credentials' }, 401);
    if (!state) return notFound();
    if (state.def.private && !(token && opts.tokens?.[token]?.includes(state.def.owner)))
      return notFound();

    if (rest.length === 0) {
      return json({
        default_branch: state.def.defaultBranch ?? 'main',
        private: !!state.def.private,
      });
    }
    if (rest[0] === 'commits' && rest[1]) {
      const sha =
        state.def.branches?.[rest[1]] ?? (state.commits.has(rest[1]) ? rest[1] : undefined);
      return sha ? json({ sha }) : notFound();
    }
    if (rest[0] === 'git' && rest[1] === 'trees' && rest[2]) {
      const recursive = url.searchParams.get('recursive') === '1';
      const where = state.commits.has(rest[2])
        ? { rev: rest[2], dir: '' }
        : state.trees.get(rest[2]);
      if (!where) return notFound();
      if (recursive && opts.truncateTrees) return json({ sha: rest[2], tree: [], truncated: true });
      return json({
        sha: rest[2],
        tree: treeRows(state, where.rev, where.dir, recursive),
        truncated: false,
      });
    }
    if (rest[0] === 'git' && rest[1] === 'blobs' && rest[2]) {
      const bytes = state.blobs.get(rest[2]);
      return bytes ? new Response(bytes as BodyInit) : notFound();
    }
    return notFound();
  };

  const handle = async (req: Request): Promise<Response> => {
    requests.push(`${req.method} ${req.url}`);
    const url = new URL(req.url);
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (url.hostname === 'raw.githubusercontent.com') {
      if (req.headers.get('authorization'))
        return new Response('Authorization is not accepted here', { status: 400 });
      const [owner, repo, rev, ...path] = segments;
      const state = states.get(`${owner}/${repo}`.toLowerCase());
      if (!state || state.def.private) return notFound();
      const slot = state.commits.get(rev)?.get(path.join('/'));
      const bytes = slot && bytesOf(slot.entry);
      return bytes ? new Response(bytes as BodyInit) : notFound();
    }
    if (url.hostname === 'api.github.com' && segments[0] === 'repos') {
      const [, owner, repo, ...rest] = segments;
      return handleApi(req, url, states.get(`${owner}/${repo}`.toLowerCase()), rest);
    }
    return notFound();
  };

  return {
    handle,
    requests,
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      return GITHUB_HOSTS.has(new URL(req.url).hostname) ? handle(req) : elsewhere(input, init);
    }) as typeof fetch,
    edit(owner, repo, rev, path, entry) {
      const state = states.get(`${owner}/${repo}`.toLowerCase());
      const slots = state?.commits.get(rev);
      if (!state || !slots) throw new Error(`fakeGitHub: no commit ${owner}/${repo}@${rev}`);
      if (entry === null) {
        slots.delete(path);
        return;
      }
      const old = slots.get(path);
      const fresh = makeSlot(state, entry);
      if (old && bytesOf(old.entry) && bytesOf(entry)) {
        state.blobs.set(old.sha, bytesOf(entry)!);
        slots.set(path, { entry, sha: old.sha });
      } else {
        slots.set(path, fresh);
      }
    },
  };
}

/** Reads a folder recursively into repo paths ('/'-separated) -> UTF-8 text. */
export function filesFromFolder(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (abs: string, rel: string) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(abs, e.name), childRel);
      else out[childRel] = readFileSync(join(abs, e.name), 'utf8');
    }
  };
  walk(dir, '');
  return out;
}
