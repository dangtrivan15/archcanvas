import { mergeBaseTiers } from '@/core/registry/inherited';
import { create } from 'zustand';
import type { FileSystem } from '../platform/fileSystem';
import type { Canvas } from '../types';
import { loadResolvedProject, type ProjectOpener } from '../storage/extendsResolver';
import { ProjectLoadError, type LoadIssue, type ResolvedProject } from '../storage/fileResolver';
import { reasonOf } from '../storage/errorText';
import type { NodeDef } from '../types/nodeDefSchema';
import { loadProjectLocal } from '../core/registry';
import { loadBuiltins } from '../core/registry/loader';
import { loadLockfile } from '../core/registry/lockfile';
import { useFileStore } from './fileStore';
import { useRegistryStore } from './registryStore';

export type BaseStatus = 'idle' | 'loading' | 'ready' | 'failed';

interface BaseStoreState {
  status: BaseStatus;
  baseName?: string;
  declaredPath?: string;
  message?: string;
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
  /** Tests and e2e only: replaces the platform opener. */
  setOpenerOverride(opener: ProjectOpener | null): void;
}

const EMPTY = {
  canvases: new Map<string, Canvas>(),
  issues: [] as LoadIssue[],
  chain: [] as { name: string; fs: FileSystem }[],
  baseFiles: new Set<string>(),
};

/** A shown diff compares combined canvases, so it recomputes when the base changes. Lazy: the stores import each other. */
function refreshDiff(): void {
  void import('./diffStore').then((m) => m.useDiffStore.getState().recompute());
}

let openerOverride: ProjectOpener | null = null;
/** Bumped by every load and by reset, so a result that arrives after either is dropped. */
let generation = 0;

/** The opened project's `projects:` entry for its `extends` base; undefined if it declares none. */
function baseEntryOf(project: ResolvedProject): unknown {
  const name = project.extends;
  const declared = (project.root.data as { projects?: Record<string, unknown> | null }).projects;
  return name !== undefined && declared && Object.hasOwn(declared, name) ? declared[name] : undefined;
}

/** Where the opened project says its base is (`projects.<extends>.path`); undefined if it says nowhere. */
export function declaredBasePath(project: ResolvedProject): string | undefined {
  const path = (baseEntryOf(project) as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' ? path : undefined;
}

/** The opener used when none is injected: no platform opens other projects yet. */
const noOpener: ProjectOpener = async ({ name }) => {
  throw new ProjectLoadError('base-unreachable', `Base project '${name}' cannot be opened: this platform cannot open other projects`);
};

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

export const useBaseStore = create<BaseStoreState>((set, get) => {
  async function run(showLoading: boolean): Promise<void> {
    const { fs, project } = useFileStore.getState();
    const extendsName = project?.extends;
    if (!fs || !project || !extendsName) {
      get().reset();
      return;
    }
    const mine = ++generation;
    const current = () => mine === generation;
    const declaredPath = declaredBasePath(project);

    if (showLoading) set({ status: 'loading', ...EMPTY, message: undefined, baseName: extendsName, declaredPath });

    const opener = openerOverride ?? noOpener;

    const fail = (message: string) => {
      if (!current()) return;
      set({ status: 'failed', ...EMPTY, baseName: extendsName, declaredPath, message });
      useRegistryStore.getState().setInherited(new Map());
      refreshDiff();
    };

    try {
      const entry = baseEntryOf(project);
      if (entry === undefined) {
        throw new ProjectLoadError('base-unloadable', `'${extendsName}' is not declared under projects:`);
      }
      const baseFs = await opener({ name: extendsName, entry, from: fs });
      const view = await loadResolvedProject(baseFs, opener);
      const wrapped = view.chain.map((h) => (h.name === view.self ? { ...h, name: extendsName } : h));
      const chain = wrapped;
      const canvases = new Map<string, Canvas>();
      for (const [id, c] of view.project.canvases) canvases.set(id, c.data);
      const issues = view.issues.map((i) => (i.project === undefined ? { ...i, project: extendsName } : i));
      const inherited = new Map<string, NodeDef>();
      for (const h of wrapped) for (const [k, d] of await typesOf(h.fs)) inherited.set(k, d);
      const baseFiles = new Set([...view.project.byFile.keys()].map((f) => f.slice(f.lastIndexOf('/') + 1)));
      if (!current()) return;
      useRegistryStore.getState().setInherited(inherited);
      set((s) => ({
        status: 'ready',
        baseName: extendsName,
        declaredPath,
        message: undefined,
        canvases,
        baseFiles,
        issues,
        chain,
        version: s.version + 1,
      }));
      refreshDiff();
    } catch (err) {
      fail(reasonOf(err));
    }
  }

  return {
    status: 'idle',
    ...EMPTY,
    version: 0,

    load: () => run(true),
    reload: () => run(false),

    reset() {
      generation++;
      set({ status: 'idle', baseName: undefined, declaredPath: undefined, message: undefined, ...EMPTY, version: 0 });
      useRegistryStore.getState().setInherited(new Map());
    },

    setOpenerOverride(opener) {
      openerOverride = opener;
    },
  };
});

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_baseStore__ = useBaseStore;
}
