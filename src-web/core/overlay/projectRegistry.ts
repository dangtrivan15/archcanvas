import type { FileSystem } from '@/platform/fileSystem';
import type { NodeDef } from '@/types';
import type { ResolvedView } from '@/storage/extendsResolver';
import { mergeBaseTiers } from '@/core/registry/inherited';
import { loadBuiltins, loadProjectLocal, type LoadProjectLocalResult } from '@/core/registry/loader';
import { createRegistry, type NodeDefRegistry } from '@/core/registry/core';
import { loadLockfile } from '@/core/registry/lockfile';

export type RegistrySource = 'project' | 'community' | 'official' | 'base' | 'builtin';

/** A project's own lockfile and project-local type definitions. */
export interface OwnTypes {
  lockfile: Awaited<ReturnType<typeof loadLockfile>>;
  local: LoadProjectLocalResult;
}

export interface ProjectRegistry {
  /** Built-ins, then each base's type definitions (outermost first), then this project's own. */
  registry: NodeDefRegistry;
  /** This project's own type-definition problems; a base's belong to the base (spec rule 5). */
  nodeDefIssues: { file: string; message: string }[];
  nodeDefWarnings: { file: string; message: string }[];
  /** Bases whose type definitions had problems, by the name the chain gives them, with how many. */
  baseNodeDefProblems: { project: string; count: number }[];
  /** Where each node type key comes from; the highest tier wins, as in the registry. */
  registrySources: Map<string, RegistrySource>;
}

/** Reads the project's lockfile and project-local types. Throws when either cannot be read. */
export async function loadOwnTypes(fs: FileSystem): Promise<OwnTypes> {
  const lockfile = await loadLockfile(fs);
  const local = await loadProjectLocal(fs, lockfile);
  return { lockfile, local };
}

/**
 * One base's type definitions, all tiers merged lowest first, and how many problems loading them had.
 * A base whose definitions cannot be read at all adds none, as one problem.
 */
async function inheritedTypes(base: FileSystem): Promise<{ defs: Map<string, NodeDef>; problems: number }> {
  let local: LoadProjectLocalResult;
  try {
    local = await loadProjectLocal(base, await loadLockfile(base));
  } catch {
    return { defs: new Map(), problems: 1 };
  }
  const defs = mergeBaseTiers(loadBuiltins(), {
    official: local.remoteOfficialNodeDefs,
    installed: local.remoteInstalledNodeDefs,
    authored: local.nodeDefs,
  });
  return { defs, problems: local.errors.length };
}

/** Builds the registry from the resolved chain and the project's own types (no store). */
export async function buildProjectRegistry(view: ResolvedView, own: OwnTypes): Promise<ProjectRegistry> {
  const { lockfile, local } = own;
  // Effective built-ins: built-ins, overridden by the outermost base, then each base inward.
  const builtins = loadBuiltins();
  const effective = new Map(builtins);
  const registrySources = new Map<string, RegistrySource>();
  for (const k of builtins.keys()) registrySources.set(k, 'builtin');
  const baseNodeDefProblems: ProjectRegistry['baseNodeDefProblems'] = [];
  for (const base of view.chain.slice(0, -1)) {
    const { defs, problems } = await inheritedTypes(base.fs);
    for (const [k, def] of defs) {
      effective.set(k, def);
      registrySources.set(k, 'base');
    }
    if (problems > 0) baseNodeDefProblems.push({ project: base.name, count: problems });
  }

  const { registry } = createRegistry(
    effective,
    local.nodeDefs,
    lockfile,
    local.remoteOfficialNodeDefs,
    local.remoteInstalledNodeDefs,
  );

  // This project's own tiers, lowest first so higher tiers overwrite.
  for (const [k, official] of local.remoteOfficialNodeDefs) {
    // A key whose fallback copy won on version still reports where that copy came from.
    const won = registry.resolve(k);
    if (won === official) registrySources.set(k, 'official');
  }
  for (const k of local.remoteInstalledNodeDefs.keys()) registrySources.set(k, 'community');
  for (const k of local.nodeDefs.keys()) registrySources.set(k, 'project');

  return {
    registry,
    nodeDefIssues: local.errors,
    nodeDefWarnings: local.warnings,
    baseNodeDefProblems,
    registrySources,
  };
}
