import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { FileSystem } from '@/platform/fileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { loadProject, type ResolvedProject } from '@/storage/fileResolver';
import { loadBuiltins, loadProjectLocal } from '@/core/registry/loader';
import { createRegistry, type NodeDefRegistry } from '@/core/registry/core';
import { loadLockfile } from '@/core/registry/lockfile';
import { CliError } from './output';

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

export interface CliProject {
  root: string;
  fs: FileSystem;
  registry: NodeDefRegistry;
  nodeDefIssues: { file: string; message: string }[];
  project: ResolvedProject;
}

/** Load canvases and assemble the registry (no network, no store). */
export async function openProject(root: string): Promise<CliProject> {
  const fs = new NodeFileSystem(root);

  let project: ResolvedProject;
  try {
    project = await loadProject(fs);
  } catch (e) {
    throw new CliError('project-unloadable', e instanceof Error ? e.message : String(e));
  }

  const lockfile = await loadLockfile(fs);
  const local = await loadProjectLocal(fs, lockfile);
  const { registry } = createRegistry(
    loadBuiltins(),
    local.nodeDefs,
    lockfile,
    local.remoteOfficialNodeDefs,
    local.remoteInstalledNodeDefs,
  );

  return { root, fs, registry, nodeDefIssues: local.errors, project };
}
