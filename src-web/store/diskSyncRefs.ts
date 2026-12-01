import type { z } from 'zod/v4';
import type { FileSystem } from '../platform/fileSystem';
import { ROOT_CANVAS_KEY, loadCanvasFile, type LoadIssue, type LoadedCanvas } from '../storage/fileResolver';
import { useFileStore } from './fileStore';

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

export const refPath = (ref: string) => `.archcanvas/${ref}`;

export function refNodes(canvas: LoadedCanvas): RefNode[] {
  const out: RefNode[] = [];
  for (const node of canvas.data.nodes ?? []) {
    if ('ref' in node && typeof node.ref === 'string' && node.ref) out.push({ id: node.id, ref: node.ref });
  }
  return out;
}

/** Ref paths named by a loaded canvas whose file is not loaded. */
export function unresolvedRefPaths(): Set<string> {
  const project = useFileStore.getState().project;
  const out = new Set<string>();
  for (const canvas of project?.canvases.values() ?? []) {
    for (const node of refNodes(canvas)) {
      const path = refPath(node.ref);
      if (!project!.byFile.has(path)) out.add(path);
    }
  }
  return out;
}

/** The loaded canvas that holds a ref node naming `path`, with that node. */
export function referrerOf(path: string): { canvas: LoadedCanvas; node: RefNode } | undefined {
  const project = useFileStore.getState().project;
  for (const canvas of project?.canvases.values() ?? []) {
    for (const node of refNodes(canvas)) {
      if (refPath(node.ref) === path) return { canvas, node };
    }
  }
  return undefined;
}

/** Loaded subsystems that no ref node reachable from the root names any more. */
export function orphanedCanvasIds(): string[] {
  const project = useFileStore.getState().project;
  if (!project) return [];
  const expected = new Map<string, Set<string>>();
  const visited = new Set<string>();
  const walk = (canvas: LoadedCanvas) => {
    if (visited.has(canvas.filePath)) return;
    visited.add(canvas.filePath);
    for (const node of refNodes(canvas)) {
      const path = refPath(node.ref);
      if (!expected.has(node.id)) expected.set(node.id, new Set());
      expected.get(node.id)!.add(path);
      const child = project.byFile.get(path);
      if (child) walk(child);
    }
  };
  walk(project.root);
  const out: string[] = [];
  for (const [id, canvas] of project.canvases) {
    if (id !== ROOT_CANVAS_KEY && !expected.get(id)?.has(canvas.filePath)) out.push(id);
  }
  return out;
}

/** `filePath` and every loaded file that reaches it through refs. */
export function ancestorsOf(filePath: string): Set<string> {
  const project = useFileStore.getState().project;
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
  fs: FileSystem,
  schema: z.ZodType<unknown>,
  parent: LoadedCanvas,
  nodes: RefNode[],
  ancestors: Set<string>,
  staged: Staged = emptyStaged(),
): Promise<Staged> {
  const project = useFileStore.getState().project;
  for (const node of nodes) {
    const path = refPath(node.ref);
    if (ancestors.has(path)) {
      staged.issues.push({
        code: 'ref-cycle',
        severity: 'error',
        file: parent.filePath,
        message: `Circular reference detected: ${node.ref}`,
      });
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
    await stageRefs(fs, schema, loaded, refNodes(loaded), new Set([...ancestors, path]), staged);
  }
  return staged;
}

/** Adds what was staged and settles the issues of every file it touched. Synchronous. */
export function commitStaged(staged: Staged): void {
  const file = useFileStore.getState();
  const added: LoadedCanvas[] = [];
  for (const [id, canvas] of staged.canvases) {
    const project = useFileStore.getState().project;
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
