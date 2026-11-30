import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { FileSystem } from '@/platform/fileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { ProjectLoadError } from '@/storage/fileResolver';
import { loadResolvedProject, type ProjectHandle, type ProjectOpener } from '@/storage/extendsResolver';
import { buildProjectModel, type ProjectModel, type LinkCheckOptions } from '@/core/overlay';
import { loadBuiltins, loadProjectLocal } from '@/core/registry/loader';
import { createRegistry, type NodeDefRegistry } from '@/core/registry/core';
import { loadLockfile } from '@/core/registry/lockfile';
import { CliError } from './output';
import type { GlobalOptions } from './args';

const PROJECT_DIR = '.archcanvas';

function hasProjectDir(dir: string): boolean {
  const p = join(dir, PROJECT_DIR);
  return existsSync(p) && statSync(p).isDirectory();
}

/** Nearest folder upward from `cwd` containing `.archcanvas/`, or the explicit `--root`. */
export function findRoot(cwd: string, explicit?: string): string {
  if (explicit !== undefined) {
    let dir = resolve(cwd, explicit);
    if (basename(dir) === PROJECT_DIR) dir = dirname(dir);
    if (!hasProjectDir(dir)) {
      throw new CliError('project-not-found', `No ${PROJECT_DIR}/ folder found at ${dir}`);
    }
    return dir;
  }
  let dir = resolve(cwd);
  for (;;) {
    if (hasProjectDir(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError('project-not-found', `No ${PROJECT_DIR}/ folder found in ${resolve(cwd)} or any parent`);
    }
    dir = parent;
  }
}

export type RegistrySource = 'project' | 'community' | 'official' | 'builtin';

export interface CliProject {
  root: string;
  fs: FileSystem;
  registry: NodeDefRegistry;
  nodeDefIssues: { file: string; message: string }[];
  /** Where each node type key comes from; the highest tier wins, as in the registry. */
  registrySources: Map<string, RegistrySource>;
  /**
   * Load the resolved project and its model. A `main.yaml` that cannot load becomes `project-unloadable`;
   * a base that cannot be reached, loaded, or loops becomes `base-unreachable`, `base-unloadable` or `extends-cycle`.
   */
  loadModel(global: GlobalOptions, cwd?: string): Promise<ProjectModel>;
  linkOptions(global: GlobalOptions, requireProjects: boolean, chain: ProjectHandle[], cwd?: string): LinkCheckOptions;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Assemble the registry (no network, no store); the canvases load lazily via `loadModel()`. */
export async function openProject(root: string): Promise<CliProject> {
  const fs = new NodeFileSystem(root);

  let lockfile: Awaited<ReturnType<typeof loadLockfile>>;
  let local: Awaited<ReturnType<typeof loadProjectLocal>>;
  try {
    lockfile = await loadLockfile(fs);
    local = await loadProjectLocal(fs, lockfile);
  } catch (e) {
    throw new CliError('project-unloadable', message(e));
  }
  const builtins = loadBuiltins();
  const { registry } = createRegistry(
    builtins,
    local.nodeDefs,
    lockfile,
    local.remoteOfficialNodeDefs,
    local.remoteInstalledNodeDefs,
  );

  // Lowest tier first so higher tiers overwrite.
  const registrySources = new Map<string, RegistrySource>();
  for (const k of builtins.keys()) registrySources.set(k, 'builtin');
  for (const k of local.remoteOfficialNodeDefs.keys()) registrySources.set(k, 'official');
  for (const k of local.remoteInstalledNodeDefs.keys()) registrySources.set(k, 'community');
  for (const k of local.nodeDefs.keys()) registrySources.set(k, 'project');

  const opener = (cwd: string): ProjectOpener => async ({ declaredPath, override, from }) => {
    const dir = override !== undefined ? resolve(cwd, override) : resolve(from.getPath() ?? root, declaredPath);
    try {
      if (!statSync(dir).isDirectory()) return null;
    } catch {
      return null;
    }
    return new NodeFileSystem(dir);
  };

  return {
    root,
    fs,
    registry,
    nodeDefIssues: local.errors,
    registrySources,
    async loadModel(global, cwd = process.cwd()) {
      try {
        const view = await loadResolvedProject(fs, opener(cwd), global.projects);
        return buildProjectModel(view, registry);
      } catch (e) {
        if (e instanceof ProjectLoadError) {
          const base = e.reason === 'base-unreachable' || e.reason === 'base-unloadable' || e.reason === 'extends-cycle';
          throw new CliError(base ? e.reason : 'project-unloadable', e.message);
        }
        throw e;
      }
    },
    linkOptions(global, requireProjects, chain, cwd = process.cwd()) {
      return { overrides: global.projects, requireProjects, chain, openProject: opener(cwd) };
    },
  };
}
