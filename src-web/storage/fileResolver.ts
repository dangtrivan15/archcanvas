import type { Document } from 'yaml';
import type { z } from 'zod/v4';
import type { FileSystem } from '../platform/fileSystem';
import { Canvas, PatchCanvas, type Edge } from '../types';
import { firstLine, reasonOf } from './errorText';
import { contentHash } from './contentHash';
import { isFlatYamlName } from '../core/refName';
import { ParseError, parseCanvas, serializeCanvas, type ParseErrorCode } from './yamlCodec';

export interface LoadedCanvas {
  filePath: string;
  data: Canvas;
  doc: Document | undefined;
  /** Hash of the file text as read from or written to disk. */
  diskHash?: string;
}

/** A canvas file as parsed from disk, validated against the schema it was read with. */
export interface CanvasFile<T> {
  filePath: string;
  data: T;
  doc: Document;
  diskHash: string;
}

export interface ResolvedProject {
  root: LoadedCanvas;
  /**
   * Keyed by ref-node id (root under ROOT_CANVAS_KEY), as the app addresses canvases.
   * Ref-node ids are unique only within one parent, so a canvas reached through a
   * second parent, or through a reused id, is missing here; use `byFile` for analysis.
   */
  canvases: Map<string, LoadedCanvas>;
  /** Every loaded canvas, root included, keyed by repo-relative file path. */
  byFile: Map<string, LoadedCanvas>;
  errors: LoadIssue[];
  /** The root's `extends` link name. Set when the project was parsed in patch mode. */
  extends?: string;
}

export type LoadIssueCode =
  | ParseErrorCode
  | 'ref-load-failed'
  | 'ref-invalid'
  | 'ref-cycle'
  | 'cross-scope-ref-unresolved'
  | 'patch-target-missing'
  | 'patch-edge-missing'
  | 'patch-target-exists'
  | 'patch-edge-exists'
  | 'patch-ref-conflict';

export interface LoadIssue {
  code: LoadIssueCode;
  /** The loaders raise only errors today. */
  severity: 'error' | 'warning';
  file: string;
  message: string;
  address?: string;
  /** Set when the issue is in a base project's files: the name its extending project gave it. */
  project?: string;
  /** On `ref-load-failed`: the path of the file that could not be read. On `ref-invalid`: the ref exactly as written. */
  target?: string;
}

export type ProjectLoadReason =
  | 'missing'
  | 'unparseable'
  | 'invalid'
  | 'version-unsupported'
  | 'base-unreachable'
  | 'base-unloadable'
  | 'extends-cycle';

/** Thrown when `main.yaml` cannot be loaded; any other broken file becomes a LoadIssue. */
export class ProjectLoadError extends Error {
  readonly code = 'project-unloadable' as const;
  readonly reason: ProjectLoadReason;
  constructor(reason: ProjectLoadReason, message: string) {
    super(message);
    this.name = 'ProjectLoadError';
    this.reason = reason;
  }
}

const REASON_BY_CODE: Record<ParseErrorCode, ProjectLoadReason> = {
  'file-unparseable': 'unparseable',
  'file-invalid': 'invalid',
  'version-unsupported': 'version-unsupported',
};


export const ROOT_CANVAS_KEY = '__root__';
export const MAIN_CANVAS_FILE = '.archcanvas/main.yaml';

/** Reads and parses `.archcanvas/main.yaml`; throws ProjectLoadError when it can't. */
export async function loadRootCanvas<T>(fs: FileSystem, schema: z.ZodType<T>): Promise<CanvasFile<T>> {
  const mainPath = MAIN_CANVAS_FILE;
  let mainContent: string;
  try {
    mainContent = await fs.readFile(mainPath);
  } catch (err) {
    throw new ProjectLoadError('missing', `Cannot read ${mainPath}: ${reasonOf(err)}`);
  }
  try {
    const { data, doc } = parseCanvas(mainContent, schema);
    return { filePath: mainPath, data, doc, diskHash: contentHash(mainContent) };
  } catch (err) {
    if (err instanceof ParseError) {
      throw new ProjectLoadError(REASON_BY_CODE[err.code], `${mainPath}: ${err.message}`);
    }
    throw err;
  }
}

/**
 * Reads and parses `.archcanvas/<ref>`. A read failure is `ref-load-failed` on `referrer`
 * (the canvas that names the file); a parse failure is reported on the file itself.
 */
export async function loadCanvasFile<T>(
  fs: FileSystem,
  ref: string,
  referrer: string,
  schema: z.ZodType<T>,
): Promise<{ canvas: CanvasFile<T> } | { issue: LoadIssue }> {
  if (!isFlatYamlName(ref)) {
    return {
      issue: {
        code: 'ref-invalid',
        severity: 'error',
        file: referrer,
        message: `Ref '${ref}' must be a file name ending in .yaml inside .archcanvas/ (no folders).`,
        target: ref,
      },
    };
  }
  const filePath = `.archcanvas/${ref}`;
  let content: string;
  try {
    content = await fs.readFile(filePath);
  } catch (err) {
    return {
      issue: {
        code: 'ref-load-failed',
        severity: 'error',
        file: referrer,
        message: `Failed to load ref '${ref}': ${reasonOf(err)}`,
        target: filePath,
      },
    };
  }
  try {
    const { data, doc } = parseCanvas(content, schema);
    return { canvas: { filePath, data, doc, diskHash: contentHash(content) } };
  } catch (err) {
    return {
      issue: {
        code: err instanceof ParseError ? err.code : 'file-unparseable',
        severity: 'error',
        file: filePath,
        message: err instanceof ParseError ? firstLine(err.message) : reasonOf(err),
      },
    };
  }
}

export async function loadProject(
  fs: FileSystem,
): Promise<ResolvedProject> {
  const errors: LoadIssue[] = [];
  const canvases = new Map<string, LoadedCanvas>();
  const byFile = new Map<string, LoadedCanvas>();
  const failed = new Set<string>(); // ref targets that could not be read or parsed
  const loaded = new Set<string>(); // already loaded (skip re-loading)
  const ancestors = new Set<string>(); // current DFS path (detect cycles)

  // Parse leniently first to learn whether this is an extending project; a plain
  // project is then re-read with the strict schema so its behaviour is unchanged.
  let root: LoadedCanvas = await loadRootCanvas(fs, PatchCanvas) as LoadedCanvas;
  const extendsName = root.data.extends;
  const schema = extendsName ? PatchCanvas : Canvas;
  if (!extendsName) root = await loadRootCanvas(fs, Canvas);
  canvases.set(ROOT_CANVAS_KEY, root);
  byFile.set(MAIN_CANVAS_FILE, root);

  await resolveRefs(fs, root, canvases, byFile, failed, errors, loaded, ancestors, schema);
  validateCrossScopeRefs(byFile, failed, errors);

  return { root, canvases, byFile, errors, ...(extendsName ? { extends: extendsName } : {}) };
}

/** '.archcanvas/svc-orders.yaml' -> 'svc-orders' */
export function canvasNameOf(filePath: string): string {
  return filePath.slice(filePath.lastIndexOf('/') + 1).replace(/\.yaml$/, '');
}

async function resolveRefs(
  fs: FileSystem,
  canvas: LoadedCanvas,
  canvases: Map<string, LoadedCanvas>,
  byFile: Map<string, LoadedCanvas>,
  failed: Set<string>,
  errors: LoadIssue[],
  loaded: Set<string>,
  ancestors: Set<string>,
  schema: z.ZodType<unknown>,
): Promise<void> {
  const nodes = canvas.data.nodes ?? [];

  for (const node of nodes) {
    if (!('ref' in node) || !node.ref) continue;

    const ref = node.ref;
    const filePath = `.archcanvas/${ref}`;

    // True cycle: this file is an ancestor in the current DFS path
    if (ancestors.has(filePath)) {
      errors.push({
        code: 'ref-cycle',
        severity: 'error',
        file: canvas.filePath,
        message: `Circular reference detected: ${ref}`,
      });
      continue;
    }

    // Diamond: already loaded via a different path — skip, no error
    if (loaded.has(filePath)) continue;

    // Mark as loaded before attempting read — if the file is missing or invalid,
    // only the first reference reports an error; subsequent references skip silently.
    loaded.add(filePath);
    ancestors.add(filePath);

    const result = await loadCanvasFile(fs, ref, canvas.filePath, schema);
    if ('issue' in result) {
      errors.push(result.issue);
    } else {
      const loadedCanvas = result.canvas as LoadedCanvas;
      canvases.set(node.id, loadedCanvas);
      byFile.set(filePath, loadedCanvas);
      await resolveRefs(fs, loadedCanvas, canvases, byFile, failed, errors, loaded, ancestors, schema);
    }
    if (!byFile.has(filePath)) failed.add(filePath);

    ancestors.delete(filePath); // backtrack
  }
}

/** Where a cross-scope ref problem sits, so a caller can say which file to fix. */
export interface CrossScopeSite {
  /** The canvas holding the edge. */
  canvas: LoadedCanvas;
  edge: Edge;
  /** Set when the target canvas loaded but lacks the node. */
  missing?: { file: string; node: string };
}

/**
 * Checks every `@ref/node` edge endpoint against the loaded canvases. Issues point at
 * the canvas holding the edge, unless `blame` names another file (and project).
 */
export function validateCrossScopeRefs(
  byFile: Map<string, LoadedCanvas>,
  failed: Set<string>,
  errors: LoadIssue[],
  blame?: (site: CrossScopeSite) => Pick<LoadIssue, 'file' | 'project'>,
): void {
  for (const canvas of byFile.values()) {
    const canvasName = canvasNameOf(canvas.filePath);
    for (const edge of canvas.data.edges ?? []) {
      const report = (message: string, missing?: CrossScopeSite['missing']) =>
        errors.push({
          code: 'cross-scope-ref-unresolved',
          severity: 'error',
          file: canvas.filePath,
          message,
          ...blame?.({ canvas, edge, ...(missing ? { missing } : {}) }),
        });
      for (const side of ['from', 'to'] as const) {
        const endpoint = edge[side];
        if (!endpoint.node.startsWith('@')) continue;

        const slashIdx = endpoint.node.indexOf('/');
        if (slashIdx === -1) {
          report(`Invalid cross-scope ref '${endpoint.node}' in canvas '${canvasName}' — missing /nodeId`);
          continue;
        }

        const refNodeId = endpoint.node.slice(1, slashIdx);
        const targetNodeId = endpoint.node.slice(slashIdx + 1);

        // Check ref-node-id exists in this canvas's nodes
        const nodes = canvas.data.nodes ?? [];
        const refNode = nodes.find((n) => n.id === refNodeId && 'ref' in n && n.ref);
        if (!refNode || !('ref' in refNode)) {
          // Agent-written YAML never passes through the engine's edge-add check.
          report(`Cross-scope ref '${endpoint.node}' — no ref node '${refNodeId}' in canvas '${canvasName}'`);
          continue;
        }

        // The ref node's own file, not its id: ids repeat across parents.
        const targetFile = `.archcanvas/${refNode.ref}`;
        // A file that failed to load already has its own issue; don't cascade.
        if (failed.has(targetFile)) continue;
        const targetCanvas = byFile.get(targetFile);
        if (!targetCanvas) {
          report(`Cross-scope ref '@${refNodeId}/${targetNodeId}' — canvas '${refNode.ref}' not loaded`);
          continue;
        }

        const targetNodes = targetCanvas.data.nodes ?? [];
        if (!targetNodes.some((n) => n.id === targetNodeId)) {
          report(
            `Cross-scope ref '@${refNodeId}/${targetNodeId}' — node '${targetNodeId}' not found in canvas '${canvasNameOf(targetCanvas.filePath)}'`,
            { file: targetFile, node: targetNodeId },
          );
        }
      }
    }
  }
}

export async function saveCanvas(
  fs: FileSystem,
  canvas: LoadedCanvas,
  schema?: z.ZodType,
): Promise<string> {
  const yamlString = serializeCanvas(canvas.data, canvas.doc, schema);
  await fs.writeFile(canvas.filePath, yamlString);
  return contentHash(yamlString);
}
