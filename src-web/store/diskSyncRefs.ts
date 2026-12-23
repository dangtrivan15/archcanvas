import type { z } from 'zod/v4';
import type { FileSystem } from '../platform/fileSystem';
import { isFlatYamlName } from '../core/refName';
import {
  loadCanvasFile,
  MAIN_CANVAS_FILE,
  type LoadIssue,
  type LoadedCanvas,
  type ResolvedProject,
} from '../storage/fileResolver';
import type { Session } from '../session/session';
import { projectPath } from '../core/projectFolder';

/** Structure sync: which ref nodes point at files the app has not loaded, and loading them. */

export interface RefNode {
  id: string;
  ref: string;
}

/** A ref whose file could not be read when it was tried. */
export interface MissingRef {
  path: string;
  node: RefNode;
  /** The canvas file holding the ref node. */
  referrer: string;
  issue: LoadIssue;
}

export interface Staged {
  canvases: [string, LoadedCanvas][];
  issues: LoadIssue[];
  missing: MissingRef[];
  /** Paths already tried in this load, so a file reached twice loads once. */
  tried: Set<string>;
}

const PARSE_CODES = new Set(['file-unparseable', 'file-invalid', 'version-unsupported']);

export const refPath = (ref: string) => projectPath(ref);

/** The message the open path gives a ref that names one of its own ancestors. */
const cycleMessage = (ref: string) => `Circular reference detected: ${ref}`;

/** The issue says why the file at `path` could not be read or parsed. */
export function isAboutFile(issue: LoadIssue, path: string): boolean {
  // A `ref-invalid` target is the ref as written, not a path.
  if (issue.code === 'ref-invalid') return issue.target !== undefined && refPath(issue.target) === path;
  return issue.target === path || (PARSE_CODES.has(issue.code) && issue.file === path);
}

export function refNodes(canvas: LoadedCanvas): RefNode[] {
  const out: RefNode[] = [];
  for (const node of canvas.data.nodes ?? []) {
    if ('ref' in node && typeof node.ref === 'string' && node.ref) out.push({ id: node.id, ref: node.ref });
  }
  return out;
}

/** A ref node whose canvas isn't loaded: the canvas holding it, the file it names, and why, when known. */
export interface UnloadedRef {
  id: string;
  parentId: string;
  path: string;
  issue: LoadIssue | undefined;
}

function unloadedRefIn(project: ResolvedProject, parentId: string, parent: LoadedCanvas, node: RefNode): UnloadedRef {
  const path = refPath(node.ref);
  const issue = project.errors.find(
    (e) =>
      isAboutFile(e, path) ||
      (e.code === 'ref-cycle' && e.file === parent.filePath && e.message === cycleMessage(node.ref)),
  );
  return { id: node.id, parentId, path, issue };
}

/** Why the canvas of ref node `id` isn't loaded; undefined when it is, or when no loaded canvas holds that ref. */
export function unloadedRef(project: ResolvedProject, id: string): UnloadedRef | undefined {
  if (project.canvases.has(id)) return undefined;
  for (const [parentId, parent] of project.canvases) {
    const node = refNodes(parent).find((n) => n.id === id);
    if (node) return unloadedRefIn(project, parentId, parent, node);
  }
  return undefined;
}

/** Ref nodes whose file isn't loaded and has a load issue saying why, one per file. */
export function unloadableRefs(project: ResolvedProject): UnloadedRef[] {
  const out: UnloadedRef[] = [];
  const files = new Set<string>();
  for (const [parentId, parent] of project.canvases) {
    for (const node of refNodes(parent)) {
      const path = refPath(node.ref);
      if (project.canvases.has(node.id) || project.byFile.has(path) || files.has(path)) continue;
      const ref = unloadedRefIn(project, parentId, parent, node);
      if (!ref.issue) continue;
      files.add(path);
      out.push(ref);
    }
  }
  return out;
}

/** Ref paths named by a loaded canvas whose file is not loaded. */
export function unresolvedRefPaths(session: Session): Set<string> {
  const project = session.file.getState().project;
  const out = new Set<string>();
  for (const canvas of project?.canvases.values() ?? []) {
    for (const node of refNodes(canvas)) {
      if (!isFlatYamlName(node.ref)) continue; // a bad ref names no file to wait for
      const path = refPath(node.ref);
      if (!project!.byFile.has(path)) out.add(path);
    }
  }
  return out;
}

/** The loaded canvas that holds a ref node naming `path`, with that node. */
export function referrerOf(session: Session, path: string): { canvas: LoadedCanvas; node: RefNode } | undefined {
  const project = session.file.getState().project;
  for (const canvas of project?.canvases.values() ?? []) {
    for (const node of refNodes(canvas)) {
      if (refPath(node.ref) === path) return { canvas, node };
    }
  }
  return undefined;
}

/** `filePath` and every loaded file that reaches it through refs. */
export function ancestorsOf(session: Session, filePath: string): Set<string> {
  const project = session.file.getState().project;
  const out = new Set([filePath]);
  let grew = true;
  while (grew && project) {
    grew = false;
    for (const canvas of project.byFile.values()) {
      if (out.has(canvas.filePath)) continue;
      if (refNodes(canvas).some((n) => out.has(refPath(n.ref)))) {
        out.add(canvas.filePath);
        grew = true;
      }
    }
  }
  return out;
}

export function emptyStaged(): Staged {
  return { canvases: [], issues: [], missing: [], tried: new Set() };
}

/**
 * Reads the files that `nodes` (refs in `parent`) name, and theirs in turn, without touching the
 * store. Follows `resolveRefs`: a file already loaded or reached twice loads once, and a file
 * that is its own ancestor is a `ref-cycle`.
 */
export async function stageRefs(
  session: Session,
  fs: FileSystem,
  schema: z.ZodType<unknown>,
  parent: LoadedCanvas,
  nodes: RefNode[],
  ancestors: Set<string>,
  staged: Staged = emptyStaged(),
): Promise<Staged> {
  const project = session.file.getState().project;
  for (const node of nodes) {
    const path = refPath(node.ref);
    if (ancestors.has(path)) {
      staged.issues.push({ code: 'ref-cycle', severity: 'error', file: parent.filePath, message: cycleMessage(node.ref) });
      continue;
    }
    if (project?.byFile.has(path) || staged.tried.has(path)) continue;
    // Ref-node ids are the canvas keys; one already used by another file cannot be added.
    if (project?.canvases.has(node.id) || staged.canvases.some(([id]) => id === node.id)) continue;
    staged.tried.add(path);

    const result = await loadCanvasFile(fs, node.ref, parent.filePath, schema);
    if ('issue' in result) {
      if (result.issue.code === 'ref-load-failed') {
        staged.missing.push({ path, node, referrer: parent.filePath, issue: result.issue });
      } else {
        staged.issues.push(result.issue);
      }
      continue;
    }
    const loaded = result.canvas as LoadedCanvas;
    staged.canvases.push([node.id, loaded]);
    await stageRefs(session, fs, schema, loaded, refNodes(loaded), new Set([...ancestors, path]), staged);
  }
  return staged;
}

/** Adds what was staged and settles the issues of every file it touched. Synchronous. */
export function commitStaged(session: Session, staged: Staged): void {
  const file = session.file.getState();
  const added: LoadedCanvas[] = [];
  for (const [id, canvas] of staged.canvases) {
    const project = session.file.getState().project;
    // Another path may have loaded it while this one was reading.
    if (!project || project.byFile.has(canvas.filePath) || project.canvases.has(id)) continue;
    file.addLoadedCanvas(id, canvas);
    added.push(canvas);
  }
  const settled = new Set(added.map((c) => c.filePath));
  for (const issue of staged.issues) {
    if (issue.code !== 'ref-cycle') settled.add(issue.target ?? issue.file);
  }
  file.updateErrors((errors) => {
    const kept = errors.filter((e) => {
      if (e.target !== undefined && settled.has(e.target)) return false;
      return !(PARSE_CODES.has(e.code) && settled.has(e.file));
    });
    const key = (e: LoadIssue) => `${e.code}|${e.file}|${e.message}`;
    const seen = new Set(kept.map(key));
    for (const issue of staged.issues) {
      if (!seen.has(key(issue))) kept.push(issue);
      seen.add(key(issue));
    }
    return kept;
  });
}

/** Ref cycles among the loaded canvases, found the way the open path finds them: depth first from the root. */
function cycleIssues(project: ResolvedProject): LoadIssue[] {
  const out: LoadIssue[] = [];
  const seen = new Set<string>();
  const path = new Set<string>();
  const walk = (canvas: LoadedCanvas) => {
    for (const node of refNodes(canvas)) {
      const file = refPath(node.ref);
      if (path.has(file)) {
        out.push({ code: 'ref-cycle', severity: 'error', file: canvas.filePath, message: cycleMessage(node.ref) });
        continue;
      }
      if (seen.has(file)) continue;
      seen.add(file);
      const child = project.byFile.get(file);
      if (!child) continue;
      path.add(file);
      walk(child);
      path.delete(file);
    }
  };
  walk(project.root);
  return out;
}

/**
 * Drops load issues whose cause is gone: a file that no loaded canvas refs any more, or that
 * is loaded now, and a ref cycle that the current refs no longer form.
 */
export function settleIssues(session: Session): void {
  const project = session.file.getState().project;
  if (!project) return;
  const referenced = new Set<string>();
  for (const canvas of project.byFile.values()) {
    for (const node of refNodes(canvas)) referenced.add(refPath(node.ref));
  }
  const key = (e: LoadIssue) => `${e.code}|${e.file}|${e.message}`;
  const cycles = cycleIssues(project);
  const current = new Set(cycles.map(key));

  const keep = (e: LoadIssue): boolean => {
    // Issues of a base project's files are not this module's to settle.
    if (e.project !== undefined) return true;
    if (e.code === 'ref-cycle') return current.has(key(e));
    // A bad ref has no file to load: it stays only while some loaded canvas still names it.
    if (e.code === 'ref-invalid') return e.target !== undefined && referenced.has(refPath(e.target));
    const file = e.code === 'ref-load-failed' ? e.target : PARSE_CODES.has(e.code) ? e.file : undefined;
    if (file === undefined || file === MAIN_CANVAS_FILE) return true;
    return referenced.has(file) && !project.byFile.has(file);
  };
  const next = project.errors.filter(keep);
  const have = new Set(next.filter((e) => e.code === 'ref-cycle').map(key));
  for (const cycle of cycles) {
    if (!have.has(key(cycle))) next.push(cycle);
    have.add(key(cycle));
  }
  if (next.length === project.errors.length && next.every((e, i) => e === project.errors[i])) return;
  session.file.getState().updateErrors(() => next);
}
