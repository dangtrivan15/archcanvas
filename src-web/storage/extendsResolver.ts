import { z } from 'zod/v4';
import { isFlatYamlName } from '../core/refName';
import type { FileSystem } from '../platform/fileSystem';
import { Canvas, PatchCanvas, type ProjectLink } from '../types';
import { edgeKeyOf } from '../types/edgeKey';
import { reasonOf } from './errorText';
import { PinError } from './pins/pin';
import {
  MAIN_CANVAS_FILE,
  ProjectLoadError,
  ROOT_CANVAS_KEY,
  canvasNameOf,
  loadCanvasFile,
  loadProject,
  loadRootCanvas,
  validateCrossScopeRefs,
  type CanvasFile,
  type CrossScopeSite,
  type LoadIssue,
  type LoadedCanvas,
  type ProjectLoadReason,
  type ResolvedProject,
} from './fileResolver';
import { applyPatch, baseProvenance, type CanvasProvenance, type Origin, type PatchResult } from './patch';
import { projectPath } from '../core/projectFolder';

export interface ProjectHandle {
  /** The `projects:` key the extending project used for it; the opened project is 'self'. */
  name: string;
  fs: FileSystem;
}

export interface ResolvedView {
  /** Always 'self'. */
  self: string;
  /** Outermost base first, the opened project last. */
  chain: ProjectHandle[];
  /** Resolved canvases. `byFile` keys use the base's file names, so addresses don't move. */
  project: ResolvedProject;
  /** Keyed by canvas name. */
  provenance: Map<string, CanvasProvenance>;
  /** Load and patch issues from every project in the chain; `project.errors` is the same list. */
  issues: LoadIssue[];
  /**
   * Canvas name -> the opened project's own file for that canvas, relative to its root:
   * its patch, a subsystem it added, or (without `extends`) the canvas itself.
   */
  patchFiles: Map<string, string>;
  /** Canvas name -> each project in the chain that wrote a file for it, outermost first -> that file. */
  writers: Map<string, Map<string, string>>;
}

/**
 * Opens the project a `projects:` entry declares. `entry` is the raw entry as `from`, the
 * project that declared it, wrote it. Throws when it can't: a PinError of kind `invalid` or
 * `no-rev` means the entry itself is wrong (see isDeclarationError); anything else means the
 * project could not be reached.
 */
export type ProjectOpener = (p: { name: string; entry: unknown; from: FileSystem }) => Promise<FileSystem>;

/** An opener failure caused by the `projects:` entry itself, not by reaching the project. */
export function isDeclarationError(err: unknown): err is PinError {
  return err instanceof PinError && (err.kind === 'invalid' || err.kind === 'no-rev');
}

const SELF = 'self';
const fileOf = (ref: string) => projectPath(ref);
/** Any mapping: enough to read `extends` before choosing the schema for the rest. */
const AnyRoot = z.looseObject({});
const ROOT_LOAD_REASONS: ReadonlySet<ProjectLoadReason> = new Set([
  'missing',
  'unparseable',
  'invalid',
  'version-unsupported',
]);

interface Writer {
  project: string;
  file: string;
}

/** One project resolved over its whole chain. */
interface Layer {
  chain: ProjectHandle[];
  byFile: Map<string, LoadedCanvas>;
  canvases: Map<string, LoadedCanvas>;
  provenance: Map<string, CanvasProvenance>;
  issues: LoadIssue[];
  /** Canvas file -> project -> the file that project wrote for that canvas. */
  writers: Map<string, Map<string, string>>;
  /** Canvas file -> node id -> the patch that removed it. */
  removed: Map<string, Map<string, Writer>>;
  /** Set when the project has no `extends`: exactly what loadProject returned. */
  plain?: ResolvedProject;
}

interface Ctx {
  open: ProjectOpener | null;
  /** Projects on the current extends path, the opened one first. */
  path: ProjectHandle[];
}

/**
 * Loads a project and its whole `extends` chain into one resolved view. Throws
 * ProjectLoadError when the opened project's `main.yaml` can't load, or when a base
 * can't be reached (`base-unreachable`), is declared wrongly or can't load
 * (`base-unloadable`) or loops (`extends-cycle`). Every other problem is an issue.
 */
export async function loadResolvedProject(
  fs: FileSystem,
  open: ProjectOpener | null,
): Promise<ResolvedView> {
  const layer = await resolveLayer(fs, SELF, { open, path: [] });
  let issues = layer.issues;
  if (!layer.plain) {
    // A patch can break a ref its base checked, so check again over the composed canvases.
    issues = issues.filter((i) => i.code !== 'cross-scope-ref-unresolved');
    validateCrossScopeRefs(layer.byFile, unloadedTargets(layer.byFile), issues, blameFor(layer));
  }
  const root = layer.byFile.get(MAIN_CANVAS_FILE)!;
  const writers = new Map(
    [...layer.byFile.keys()].map((file) => [canvasNameOf(file), new Map(layer.writers.get(file))] as const),
  );
  const patchFiles = new Map<string, string>();
  for (const [name, byProject] of writers) {
    const own = byProject.get(SELF);
    if (own !== undefined) patchFiles.set(name, own);
  }
  return {
    self: SELF,
    chain: layer.chain,
    project: layer.plain
      ? { ...layer.plain, errors: issues }
      : { root, canvases: layer.canvases, byFile: layer.byFile, errors: issues },
    provenance: layer.provenance,
    issues,
    patchFiles,
    writers,
  };
}

async function resolveLayer(fs: FileSystem, name: string, ctx: Ctx): Promise<Layer> {
  try {
    const peek = await loadRootCanvas(fs, AnyRoot);
    const base = peek.data.extends;
    if (typeof base !== 'string') return plainLayer(fs, name, await loadProject(fs));

    const root = await loadRootCanvas(fs, PatchCanvas);
    const self = { name, fs };
    const onPath = [...ctx.path, self];
    const baseFs = await openBase(self, base, root.data.projects, ctx);
    if (isOnPath(baseFs, onPath)) {
      throw new ProjectLoadError('extends-cycle', `Extends cycle: ${[...onPath.map((h) => h.name), base].join(' -> ')}`);
    }
    const below = await resolveLayer(baseFs, base, { ...ctx, path: onPath });
    return await compose(below, self, root);
  } catch (err) {
    // A base whose own main.yaml fails makes every project above it unusable.
    if (name !== SELF && err instanceof ProjectLoadError && ROOT_LOAD_REASONS.has(err.reason)) {
      throw new ProjectLoadError(
        err.reason === 'missing' ? 'base-unreachable' : 'base-unloadable',
        `Base project '${name}': ${err.message}`,
      );
    }
    throw err;
  }
}

async function openBase(
  from: ProjectHandle,
  base: string,
  projects: Record<string, ProjectLink> | null | undefined,
  ctx: Ctx,
): Promise<FileSystem> {
  // Own keys only: a name like an Object.prototype member is not declared.
  const decl = projects && Object.hasOwn(projects, base) ? projects[base] : undefined;
  const where = from.name === SELF ? '' : `Base project '${from.name}': `;
  if (!decl) {
    throw new ProjectLoadError(
      'base-unloadable',
      `${where}${MAIN_CANVAS_FILE}: extends '${base}', which is not declared under projects:`,
    );
  }
  const unreachable = (why: string) =>
    new ProjectLoadError('base-unreachable', `Base project '${base}' cannot be opened: ${why}`);

  if (!ctx.open) throw unreachable('this platform cannot open other projects');
  try {
    return await ctx.open({ name: base, entry: decl, from: from.fs });
  } catch (err) {
    if (isDeclarationError(err)) throw new ProjectLoadError('base-unloadable', `${where}${err.message}`);
    // A PinError message is written for the user; any other error may carry a machine path.
    throw unreachable(err instanceof PinError ? err.message : reasonOf(err));
  }
}

/**
 * The same project: the same folder when the filesystem has one (the opener
 * gives a canonical path), otherwise the same instance. Never the same name:
 * two different bases may be declared under the same `projects:` key.
 */
function isOnPath(fs: FileSystem, path: ProjectHandle[]): boolean {
  const dir = fs.getPath();
  return path.some((h) => (dir !== null ? h.fs.getPath() === dir : h.fs === fs));
}

function plainLayer(fs: FileSystem, name: string, project: ResolvedProject): Layer {
  const provenance = new Map<string, CanvasProvenance>();
  const writers = new Map<string, Map<string, string>>();
  for (const [file, canvas] of project.byFile) {
    provenance.set(canvasNameOf(file), writtenBy(canvas.data, name, 'base'));
    writers.set(file, new Map([[name, file]]));
  }
  return {
    chain: [{ name, fs }],
    byFile: project.byFile,
    canvases: project.canvases,
    provenance,
    issues: tagged([...project.errors, ...strayExtends(project.byFile.values())], name),
    writers,
    removed: new Map(),
    plain: project,
  };
}

/** Applies one extending project's patch tree over its resolved base. */
async function compose(below: Layer, self: ProjectHandle, root: CanvasFile<PatchCanvas>): Promise<Layer> {
  const { name, fs } = self;
  const byFile = new Map(below.byFile);
  const provenance = new Map(below.provenance);
  const writers = new Map([...below.writers].map(([f, w]) => [f, new Map(w)]));
  const removed = new Map([...below.removed].map(([f, r]) => [f, new Map(r)]));
  const own: LoadIssue[] = [];
  /** Base canvas file -> the ref of this project's one patch for it (spec rule 6). */
  const patchedWith = new Map<string, string>([[MAIN_CANVAS_FILE, 'main.yaml']]);
  const baseNames = new Set([...below.byFile.keys()].map(canvasNameOf));
  const added = new Set<string>();

  const apply = (target: string, patch: CanvasFile<PatchCanvas>): PatchResult => {
    const base = byFile.get(target)!;
    const result = applyPatch(base.data, patch.data, provenance.get(canvasNameOf(target))!, {
      project: name,
      file: patch.filePath,
    });
    byFile.set(target, { filePath: target, data: result.canvas });
    provenance.set(canvasNameOf(target), result.provenance);
    entry(writers, target).set(name, patch.filePath);
    const kept = new Set((result.canvas.nodes ?? []).map((n) => n.id));
    for (const n of base.data.nodes ?? []) {
      if (!kept.has(n.id)) entry(removed, target).set(n.id, { project: name, file: patch.filePath });
    }
    own.push(...result.issues, ...strayExtends([patch]));
    return result;
  };

  /** An added subsystem is a full canvas in this project, like any subsystem loadProject reads. */
  const addSubsystem = async (ref: string, referrer: string, ancestors: Set<string>): Promise<void> => {
    if (!isFlatYamlName(ref)) {
      // A bad ref names no file, so it is reported as such before any name comparison.
      const bad = await loadCanvasFile(fs, ref, referrer, Canvas);
      if ('issue' in bad) own.push(bad.issue);
      return;
    }
    const file = fileOf(ref);
    if (ancestors.has(file)) {
      own.push({ code: 'ref-cycle', severity: 'error', file: referrer, message: `Circular reference detected: ${ref}` });
      return;
    }
    if (added.has(file)) return;
    added.add(file);
    if (baseNames.has(canvasNameOf(file))) {
      own.push({
        code: 'file-invalid',
        severity: 'error',
        file,
        message: `Added subsystem '${ref}' has the same name as a canvas in the base project`,
      });
      return;
    }
    const loaded = await loadCanvasFile(fs, ref, referrer, Canvas);
    if ('issue' in loaded) {
      own.push(loaded.issue);
      return;
    }
    const canvas: LoadedCanvas = loaded.canvas;
    byFile.set(file, canvas);
    provenance.set(canvasNameOf(file), writtenBy(canvas.data, name, 'added'));
    writers.set(file, new Map([[name, file]]));
    own.push(...strayExtends([canvas]));
    ancestors.add(file);
    for (const node of canvas.data.nodes ?? []) {
      if ('ref' in node && node.ref) await addSubsystem(node.ref, file, ancestors);
    }
    ancestors.delete(file);
  };

  /** Follows a patch's refs: base subsystems get this project's patch, added ones load whole. */
  const walk = async (result: PatchResult, patchFile: string): Promise<void> => {
    for (const [refId, ref] of result.patchRefs) {
      const refNode = (result.canvas.nodes ?? []).find((n) => n.id === refId);
      const target = refNode && 'ref' in refNode && refNode.ref ? fileOf(refNode.ref) : undefined;
      // A base subsystem that failed to load already has its own issue in the base.
      if (target === undefined || !byFile.has(target)) continue;
      const first = patchedWith.get(target);
      if (first !== undefined) {
        if (first !== ref) {
          own.push({
            code: 'patch-ref-conflict',
            severity: 'error',
            file: patchFile,
            message: `Subsystem '${canvasNameOf(target)}' is already patched by '${first}'; '${ref}' is ignored`,
          });
        }
        continue;
      }
      patchedWith.set(target, ref);
      const loaded = await loadCanvasFile(fs, ref, patchFile, PatchCanvas);
      if ('issue' in loaded) {
        own.push(loaded.issue);
        continue;
      }
      await walk(apply(target, loaded.canvas), loaded.canvas.filePath);
    }
    for (const ref of result.addedRefs.values()) await addSubsystem(ref, patchFile, new Set());
  };

  await walk(apply(MAIN_CANVAS_FILE, root), MAIN_CANVAS_FILE);

  // Subsystems whose ref node a patch removed leave the view.
  const canvases = canvasesById(byFile);
  const reachable = new Set([...canvases.values()].map((c) => c.filePath));
  for (const file of [...byFile.keys()]) if (!reachable.has(file)) byFile.delete(file);

  return {
    chain: [...below.chain, self],
    byFile,
    canvases,
    provenance: new Map([...byFile.keys()].map((f) => [canvasNameOf(f), provenance.get(canvasNameOf(f))!])),
    issues: [...below.issues, ...tagged(own, name)],
    writers,
    removed,
  };
}

/** The root, then each subsystem under the id of the first ref node reaching it, as loadProject keys them. */
function canvasesById(byFile: Map<string, LoadedCanvas>): Map<string, LoadedCanvas> {
  const root = byFile.get(MAIN_CANVAS_FILE)!;
  const canvases = new Map([[ROOT_CANVAS_KEY, root]]);
  const seen = new Set([MAIN_CANVAS_FILE]);
  const visit = (canvas: LoadedCanvas) => {
    for (const node of canvas.data.nodes ?? []) {
      if (!('ref' in node) || !node.ref) continue;
      const file = fileOf(node.ref);
      const child = byFile.get(file);
      if (!child || seen.has(file)) continue;
      seen.add(file);
      canvases.set(node.id, child);
      visit(child);
    }
  };
  visit(root);
  return canvases;
}

/** Ref targets with no canvas: each failed to load and already has its own issue. */
function unloadedTargets(byFile: Map<string, LoadedCanvas>): Set<string> {
  const out = new Set<string>();
  for (const canvas of byFile.values()) {
    for (const node of canvas.data.nodes ?? []) {
      if ('ref' in node && node.ref && !byFile.has(fileOf(node.ref))) out.add(fileOf(node.ref));
    }
  }
  return out;
}

/** The file to fix: the patch that removed the missing target, else whoever last wrote the edge. */
function blameFor(layer: Layer) {
  const at = (project: string, file: string): Pick<LoadIssue, 'file' | 'project'> =>
    project === SELF ? { file } : { file, project };
  return (site: CrossScopeSite) => {
    const remover = site.missing && layer.removed.get(site.missing.file)?.get(site.missing.node);
    if (remover) return at(remover.project, remover.file);
    const { canvas, edge } = site;
    const writers = layer.writers.get(canvas.filePath) ?? new Map<string, string>();
    const key = edgeKeyOf(edge.from.node, edge.from.port, edge.to.node, edge.to.port);
    const project =
      layer.provenance.get(canvasNameOf(canvas.filePath))?.edges.get(key)?.project ?? [...writers.keys()].at(-1) ?? SELF;
    return at(project, writers.get(project) ?? canvas.filePath);
  };
}

/**
 * Provenance for a canvas as `project` wrote it. `baseProvenance` gives `project` every
 * path field the canvas holds, entities included: the per-layer baseline (spec rule 7)
 * that later patches' appends keep per entry.
 */
function writtenBy(canvas: Canvas, project: string, origin: Origin): CanvasProvenance {
  const prov = baseProvenance(canvas, project);
  if (origin !== 'base') {
    for (const items of [prov.nodes, prov.edges, prov.entities]) {
      for (const key of items.keys()) items.set(key, { origin, project });
    }
  }
  return prov;
}

/** `extends` belongs only in a root main.yaml. */
function strayExtends(canvases: Iterable<{ filePath: string; data: { extends?: unknown } }>): LoadIssue[] {
  const out: LoadIssue[] = [];
  for (const { filePath, data } of canvases) {
    if (filePath !== MAIN_CANVAS_FILE && data.extends !== undefined) {
      out.push({
        code: 'file-invalid',
        severity: 'error',
        file: filePath,
        message: "'extends' is only allowed in the root main.yaml",
      });
    }
  }
  return out;
}

function tagged(issues: LoadIssue[], project: string): LoadIssue[] {
  return project === SELF ? issues : issues.map((i) => (i.project !== undefined ? i : { ...i, project }));
}

function entry<V>(map: Map<string, Map<string, V>>, key: string): Map<string, V> {
  let inner = map.get(key);
  if (!inner) map.set(key, (inner = new Map()));
  return inner;
}
