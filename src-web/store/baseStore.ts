import { mergeBaseTiers } from '@/core/registry/inherited';
import { create } from 'zustand';
import type { FileSystem } from '../platform/fileSystem';
import type { Canvas, ProjectLink } from '../types';
import { PatchCanvas } from '../types';
import { createBaseOpener, baseHandleKey, type BaseAccess } from '../platform/baseOpener';
import { loadResolvedProject, type ProjectOpener } from '../storage/extendsResolver';
import { ProjectLoadError, loadRootCanvas, type LoadIssue, type ResolvedProject } from '../storage/fileResolver';
import { reasonOf } from '../storage/errorText';
import type { NodeDef } from '../types/nodeDefSchema';
import { loadProjectLocal } from '../core/registry';
import { loadBuiltins } from '../core/registry/loader';
import { loadLockfile } from '../core/registry/lockfile';
import { contentHash } from '../storage/contentHash';
import { useFileStore } from './fileStore';
import { useRegistryStore } from './registryStore';

export type BaseStatus = 'idle' | 'loading' | 'ready' | 'needs-folder' | 'needs-permission' | 'failed';

interface BaseStoreState {
  status: BaseStatus;
  baseName?: string;
  declaredPath?: string;
  message?: string;
  /** Combined canvases of the base, by canvas id (ROOT_CANVAS_KEY for the root). Empty unless `ready`. */
  canvases: Map<string, Canvas>;
  /** Every base issue, tagged with the name of the project it came from. */
  issues: LoadIssue[];
  /** File names directly under the opened project's `.archcanvas`, as of the last load: names a new patch file must not take. */
  ownFiles: Set<string>;
  /** File names of every canvas in the base chain, as of the last load: names a new subsystem file must not take. */
  baseFiles: Set<string>;
  /** Bumped on every successful (re)load. */
  version: number;
  /** The base projects, outermost first; the last is the immediate base. */
  chain: { name: string; fs: FileSystem }[];
  /**
   * Every base filesystem the last load opened, with the hash of each file as the load read it
   * (`undefined` = it was not there). Kept when the load fails, so the base can be watched back to health.
   */
  watch: { fs: FileSystem; files: Map<string, string | undefined> }[];

  load(): Promise<void>;
  reload(): Promise<void>;
  reset(): void;
  /** Tests and e2e only: replaces the platform opener. */
  setOpenerOverride(opener: ProjectOpener | null): void;
  /** Web: pick a folder, check it holds a project, remember it, and load. */
  chooseFolder(baseName: string): Promise<void>;
  /** Web: ask for read access to the remembered folder, then load. */
  allowAccess(baseName: string): Promise<void>;
}

const EMPTY = {
  canvases: new Map<string, Canvas>(),
  issues: [] as LoadIssue[],
  chain: [] as { name: string; fs: FileSystem }[],
  ownFiles: new Set<string>(),
  baseFiles: new Set<string>(),
  watch: [] as { fs: FileSystem; files: Map<string, string | undefined> }[],
};

/** A shown diff compares combined canvases, so it recomputes when the base changes. Lazy: the stores import each other. */
function refreshDiff(): void {
  void import('./diffStore').then((m) => m.useDiffStore.getState().recompute());
}

let openerOverride: ProjectOpener | null = null;
/** Bumped by every load and by reset, so a result that arrives after either is dropped. */
let generation = 0;

const openedKeyOf = (fs: FileSystem) => fs.getPath() ?? fs.getName();

/** Where the opened project says its base is (`projects.<extends>.path`); undefined if it says nowhere. */
export function declaredBasePath(project: ResolvedProject): string | undefined {
  const name = project.extends;
  const declared = (project.root.data as { projects?: Record<string, ProjectLink> | null }).projects;
  return name !== undefined && declared && Object.hasOwn(declared, name) ? declared[name].path : undefined;
}

/**
 * Wraps a base filesystem so every file the loader reads is hashed as it is read. The
 * wrapper is what the loader sees; `original` is what the watch uses.
 */
function recording(original: FileSystem, files: Map<string, string | undefined>): FileSystem {
  return {
    getName: () => original.getName(),
    getPath: () => original.getPath(),
    async readFile(path) {
      try {
        const content = await original.readFile(path);
        files.set(path, contentHash(content));
        return content;
      } catch (err) {
        files.set(path, undefined);
        throw err;
      }
    },
    readFileBytes: (p) => original.readFileBytes(p),
    stat: (p) => original.stat(p),
    writeFile: () => Promise.reject(new Error('A base project is read-only')),
    listFiles: (p) => original.listFiles(p),
    exists: (p) => original.exists(p),
    mkdir: () => Promise.reject(new Error('A base project is read-only')),
    listEntries: (p) => original.listEntries(p),
    listFilesRecursive: (p, i) => original.listFilesRecursive(p, i),
    deleteFile: () => Promise.reject(new Error('A base project is read-only')),
  };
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

    /** The most recent base the opener could not reach, and why. */
    let failure: { name: string; declaredPath: string; access: BaseAccess } | null = null;
    const record = (name: string, path: string, access: BaseAccess) => {
      if (access.status !== 'ok') failure = { name, declaredPath: path, access };
    };
    const inner = openerOverride ?? createBaseOpener({ openedFs: fs, openedKey: openedKeyOf(fs), record });
    const watch: { fs: FileSystem; files: Map<string, string | undefined> }[] = [];
    const originals = new Map<FileSystem, FileSystem>();
    const opener: ProjectOpener = async (p) => {
      // The opener works on real filesystems: a wrapper is private to this load.
      const opened = await inner({ ...p, from: originals.get(p.from) ?? p.from });
      if (!opened) return null;
      // A way back to the opened project stays that project's own filesystem, so the cycle check sees it.
      if (opened === fs) return opened;
      const known = [...originals].find(([, o]) => o === opened || (opened.getPath() !== null && o.getPath() === opened.getPath()));
      if (known) return known[0];
      const files = new Map<string, string | undefined>();
      const wrapped = recording(opened, files);
      originals.set(wrapped, opened);
      watch.push({ fs: opened, files });
      return wrapped;
    };

    const fail = (message: string) => {
      if (!current()) return;
      const f = failure as { name: string; declaredPath: string; access: BaseAccess } | null;
      const status: BaseStatus =
        f && (f.access.status === 'needs-folder' || f.access.status === 'needs-permission') ? f.access.status : 'failed';
      set({
        status,
        ...EMPTY,
        baseName: f?.name ?? extendsName,
        declaredPath: f?.declaredPath ?? declaredPath,
        message: status === 'failed' ? message : (f?.access as { reason?: string }).reason,
        watch,
      });
      useRegistryStore.getState().setInherited(new Map());
      refreshDiff();
    };

    try {
      if (declaredPath === undefined) {
        throw new ProjectLoadError('base-unloadable', `'${extendsName}' is not declared under projects:`);
      }
      const baseFs = await opener({ name: extendsName, declaredPath, from: fs });
      if (!baseFs) {
        const f = failure as { access: BaseAccess } | null;
        throw new ProjectLoadError('base-unreachable', (f?.access as { reason?: string } | undefined)?.reason ?? 'no project found there');
      }
      const view = await loadResolvedProject(baseFs, opener, new Map());
      const wrapped = view.chain.map((h) => (h.name === view.self ? { ...h, name: extendsName } : h));
      const chain = wrapped.map((h) => ({ ...h, fs: originals.get(h.fs) ?? h.fs }));
      const canvases = new Map<string, Canvas>();
      for (const [id, c] of view.project.canvases) canvases.set(id, c.data);
      const issues = view.issues.map((i) => (i.project === undefined ? { ...i, project: extendsName } : i));
      const inherited = new Map<string, NodeDef>();
      for (const h of wrapped) for (const [k, d] of await typesOf(h.fs)) inherited.set(k, d);
      const baseFiles = new Set([...view.project.byFile.keys()].map((f) => f.slice(f.lastIndexOf('/') + 1)));
      let ownFiles = new Set<string>();
      try {
        ownFiles = new Set((await fs.listEntries('.archcanvas')).map((e) => e.name));
      } catch {
        // An unreadable listing only means no names are known to be taken.
      }
      if (!current()) return;
      useRegistryStore.getState().setInherited(inherited);
      set((s) => ({
        status: 'ready',
        baseName: extendsName,
        declaredPath,
        message: undefined,
        canvases,
        ownFiles,
        baseFiles,
        issues,
        chain,
        watch,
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

    async chooseFolder(baseName) {
      const fs = useFileStore.getState().fs;
      if (!fs) return;
      try {
        const handle = await (
          window as unknown as { showDirectoryPicker(o: { mode: 'read' }): Promise<FileSystemDirectoryHandle> }
        ).showDirectoryPicker({ mode: 'read' });
        const { WebFileSystem } = await import('../platform/webFileSystem');
        try {
          await loadRootCanvas(new WebFileSystem(handle), PatchCanvas);
        } catch (err) {
          set({ message: `That folder is not an ArchCanvas project (${baseName}): ${reasonOf(err)}` });
          return;
        }
        const { storeHandle } = await import('../platform/handleStore');
        await storeHandle(baseHandleKey(openedKeyOf(fs), baseName), handle);
      } catch (err) {
        // The user closing the picker is not an error.
        set({ message: (err as { name?: string })?.name === 'AbortError' ? undefined : reasonOf(err) });
        return;
      }
      await get().load();
    },

    async allowAccess(baseName) {
      const fs = useFileStore.getState().fs;
      if (!fs) return;
      try {
        const { getHandle, requestHandlePermission } = await import('../platform/handleStore');
        const handle = await getHandle(baseHandleKey(openedKeyOf(fs), baseName));
        if (!handle) {
          set({ status: 'needs-folder' });
          return;
        }
        await requestHandlePermission(handle, 'read');
      } catch (err) {
        set({ message: reasonOf(err) });
        return;
      }
      await get().load();
    },
  };
});

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_baseStore__ = useBaseStore;
}
