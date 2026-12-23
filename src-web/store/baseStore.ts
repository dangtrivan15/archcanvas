import { mergeBaseTiers } from '@/core/registry/inherited';
import { createStore, type StoreApi } from 'zustand';
import { isWritable, type FileSystem } from '../platform/fileSystem';
import type { Canvas } from '../types';
import { loadResolvedProject, type ProjectOpener, type ResolvedView } from '../storage/extendsResolver';
import { ProjectLoadError, type LoadIssue, type ResolvedProject } from '../storage/fileResolver';
import { reasonOf } from '../storage/errorText';
import { createPinOpener } from '../storage/pins/opener';
import type { EnsureDeps } from '../storage/pins/ensurePin';
import { PinError, parsePin, parsePinTarget, type PinErrorKind } from '../storage/pins/pin';
import type { NodeDef } from '../types/nodeDefSchema';
import { loadProjectLocal } from '../core/registry';
import { loadBuiltins } from '../core/registry/loader';
import { loadLockfile } from '../core/registry/lockfile';
import { useFileStore } from './fileStore';
import { useRegistryStore } from './registryStore';
import type { Session } from '@/session';
import { sessionStore } from '@/session/bridge';

/**
 * `needs-cli`: GitHub won't show a repository of the chain without a token (it is private, or missing). The web app
 * never holds GitHub tokens, so the CLI downloads it into this folder and a load uses that copy.
 * `not-saved`: a view-only copy has no intact vendored copy of a base, and never downloads one.
 */
export type BaseStatus = 'idle' | 'loading' | 'ready' | 'needs-cli' | 'failed' | 'not-saved';

export interface BaseStoreState {
  status: BaseStatus;
  baseName?: string;
  /** `failed` and `needs-cli`: why. `ready`: a notice from the load (a downloaded copy that had to be replaced), if any. */
  message?: string;
  /** `needs-cli` and `failed` after a PinError: the repository that could not be read, as `<owner>/<repo>`. */
  repo?: string;
  /** A pinned project is being downloaded for the load in progress. */
  downloading: boolean;
  /** The kind of the PinError that ended the last load; undefined when it did not end with one. */
  failureKind?: PinErrorKind;
  /** Combined canvases of the base, by canvas id (ROOT_CANVAS_KEY for the root). Empty unless `ready`. */
  canvases: Map<string, Canvas>;
  /** Every base issue, tagged with the name of the project it came from. */
  issues: LoadIssue[];
  /** File names of every canvas in the base chain, as of the last load: names a new subsystem file must not take. */
  baseFiles: Set<string>;
  /** Bumped on every successful (re)load. */
  version: number;
  /** The base projects, outermost first; the last is the immediate base. */
  chain: { name: string; fs: FileSystem }[];
  load(): Promise<void>;
  reload(): Promise<void>;
  reset(): void;
  /** Tests and e2e only: replaces the pin opener. */
  setOpenerOverride(opener: ProjectOpener | null): void;
}

const EMPTY = {
  canvases: new Map<string, Canvas>(),
  issues: [] as LoadIssue[],
  chain: [] as { name: string; fs: FileSystem }[],
  baseFiles: new Set<string>(),
};

const NO_FAILURE = {
  message: undefined,
  repo: undefined,
  failureKind: undefined,
};

/** The opened project's `projects:` entry for its `extends` base; undefined if it declares none. */
export function declaredBaseEntry(project: ResolvedProject): unknown {
  const name = project.extends;
  const declared = (project.root.data as { projects?: Record<string, unknown> | null }).projects;
  return name !== undefined && declared && Object.hasOwn(declared, name) ? declared[name] : undefined;
}

/**
 * The pin an entry declares, as one string: equal for two entries exactly when they name the
 * same downloaded copy (repository and commit in any case, the folder as written). Undefined
 * when the entry is not a valid pin.
 */
export function pinIdentity(entry: unknown): string | undefined {
  try {
    const pin = parsePin('', entry);
    return `${pin.git.toLowerCase()}@${pin.rev.toLowerCase()}#${pin.path}`;
  } catch {
    return undefined;
  }
}

/** `<owner>/<repo>` of the repository an entry names; undefined if it names none. */
function repoOf(name: string, entry: unknown): string | undefined {
  try {
    const target = parsePinTarget(name, entry);
    return `${target.owner}/${target.repo}`;
  } catch {
    return undefined;
  }
}

/**
 * The text shown for a failed load. Pin and resolver messages are written for the user and
 * kept whole; any other error is reduced to a short reason without machine paths.
 */
function messageOf(err: unknown): string {
  return err instanceof PinError || err instanceof ProjectLoadError ? err.message : reasonOf(err);
}

/**
 * The resolver loads the base as if it were the opened project, so a failure of the base itself
 * (its own main.yaml or `projects:` entries) names no project; a failure further down the chain
 * already starts with the name of the project it belongs to.
 */
function namingBase(err: unknown, name: string): unknown {
  if (err instanceof ProjectLoadError && !err.message.startsWith("Base project '")) {
    return new ProjectLoadError(err.reason, `Base project '${name}': ${err.message}`);
  }
  return err;
}

/** One base's own types, all tiers merged lowest first. A base whose types can't be read adds none. */
async function typesOf(fs: FileSystem): Promise<Map<string, NodeDef>> {
  try {
    const local = await loadProjectLocal(fs, await loadLockfile(fs));
    return mergeBaseTiers(loadBuiltins(), {
      official: local.remoteOfficialNodeDefs,
      installed: local.remoteInstalledNodeDefs,
      authored: local.nodeDefs,
    });
  } catch {
    return new Map();
  }
}

export function createBaseStore(session: Session): StoreApi<BaseStoreState> {
  let openerOverride: ProjectOpener | null = null;
  /** Bumped by every load and by reset, so a result that arrives after either is dropped. */
  let generation = 0;
  // A session that is disposed takes no late result.
  session.own(() => {
    generation++;
  });

  /** A shown diff compares combined canvases, so it recomputes when the base changes. */
  function refreshDiff(): void {
    void Promise.resolve().then(() => {
      if (session.disposed) return;
      session.diff.getState().recompute();
    });
  }

  return createStore<BaseStoreState>()((set, get) => {
    async function run(showLoading: boolean): Promise<void> {
      const { fs, project } = useFileStore.getState();
      const extendsName = project?.extends;
      if (!fs || !project || !extendsName) {
        get().reset();
        return;
      }
      const mine = ++generation;
      const current = () => mine === generation;

      set(showLoading
        ? { status: 'loading', ...EMPTY, ...NO_FAILURE, baseName: extendsName, downloading: false }
        : { downloading: false });

      let notice: string | undefined;
      const deps: EnsureDeps = {
        fetch: ((input, init) => globalThis.fetch(input, init)) as typeof fetch,
        // Page scripts and extensions could read any token the app held, so it never has one.
        tokenFor: async () => undefined,
        // Read now, never cached: the file system decides whether this load may download.
        mayDownload: isWritable(fs),
        onDownload() {
          if (current()) set({ downloading: true });
        },
        onNotice(message) {
          notice = message;
        },
      };
      const open = openerOverride ?? createPinOpener(fs, deps);

      /** The last PinError an open threw, with the repository of the entry it was opening. */
      let pinFailure: { error: PinError; repo?: string } | undefined;
      const opener: ProjectOpener = async (p) => {
        try {
          return await open(p);
        } catch (err) {
          if (err instanceof PinError) pinFailure = { error: err, repo: repoOf(p.name, p.entry) };
          throw err;
        }
      };

      try {
        const entry = declaredBaseEntry(project);
        if (entry === undefined) {
          throw new ProjectLoadError('base-unloadable', `'${extendsName}' is not declared under projects:`);
        }
        const baseFs = await opener({ name: extendsName, entry, from: fs });
        let view: ResolvedView;
        try {
          view = await loadResolvedProject(baseFs, opener);
        } catch (err) {
          throw namingBase(err, extendsName);
        }
        const chain = view.chain.map((h) => (h.name === view.self ? { ...h, name: extendsName } : h));
        const canvases = new Map<string, Canvas>();
        for (const [id, c] of view.project.canvases) canvases.set(id, c.data);
        const issues = view.issues.map((i) => (i.project === undefined ? { ...i, project: extendsName } : i));
        const inherited = new Map<string, NodeDef>();
        for (const h of chain) for (const [k, d] of await typesOf(h.fs)) inherited.set(k, d);
        const baseFiles = new Set([...view.project.byFile.keys()].map((f) => f.slice(f.lastIndexOf('/') + 1)));
        if (!current()) return;
        useRegistryStore.getState().setInherited(inherited);
        set((s) => ({
          status: 'ready',
          baseName: extendsName,
          ...NO_FAILURE,
          message: notice,
          downloading: false,
          canvases,
          baseFiles,
          issues,
          chain,
          version: s.version + 1,
        }));
        refreshDiff();
      } catch (err) {
        if (!current()) return;
        const pinError = pinFailure?.error;
        if (pinError?.kind === 'needs-token') {
          set({
            status: 'needs-cli',
            ...EMPTY,
            ...NO_FAILURE,
            baseName: extendsName,
            message: pinError.message,
            repo: pinFailure!.repo,
            failureKind: pinError.kind,
            downloading: false,
          });
        } else if (pinError?.kind === 'not-saved') {
          set({
            status: 'not-saved',
            ...EMPTY,
            ...NO_FAILURE,
            baseName: extendsName,
            message: pinError.message,
            repo: pinFailure!.repo,
            failureKind: pinError.kind,
            downloading: false,
          });
        } else {
          set({
            status: 'failed',
            ...EMPTY,
            ...NO_FAILURE,
            baseName: extendsName,
            message: messageOf(err),
            repo: pinFailure?.repo,
            failureKind: pinError?.kind,
            downloading: false,
          });
        }
        useRegistryStore.getState().setInherited(new Map());
        refreshDiff();
      }
    }

    return {
      status: 'idle',
      ...EMPTY,
      downloading: false,
      version: 0,

      load: () => run(true),
      reload: () => run(false),

      reset() {
        generation++;
        set({ status: 'idle', baseName: undefined, ...NO_FAILURE, downloading: false, ...EMPTY, version: 0 });
        useRegistryStore.getState().setInherited(new Map());
      },

      setOpenerOverride(opener) {
        openerOverride = opener;
      },
    };
  });
}

export const useBaseStore = sessionStore('base');

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_baseStore__ = useBaseStore;
}
