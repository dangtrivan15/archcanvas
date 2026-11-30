import type { Document } from 'yaml';
import type { FileSystem } from '../platform/fileSystem';
import type { Canvas } from '../types';
import { firstLine, reasonOf } from './errorText';
import { ParseError, parseCanvas, serializeCanvas, type ParseErrorCode } from './yamlCodec';

export interface LoadedCanvas {
  filePath: string;
  data: Canvas;
  doc: Document | undefined;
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
}

export type LoadIssueCode =
  | ParseErrorCode
  | 'ref-load-failed'
  | 'ref-cycle'
  | 'cross-scope-ref-unresolved'
  | 'deployment-duplicate'
  | 'patch-target-missing'
  | 'patch-edge-missing';

export interface LoadIssue {
  code: LoadIssueCode;
  severity: 'error';
  file: string;
  message: string;
  address?: string;
  deployment?: string;
}

export type ResolutionError = LoadIssue;

export type ProjectLoadReason = 'missing' | 'unparseable' | 'invalid' | 'version-unsupported';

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

export async function loadProject(
  fs: FileSystem,
): Promise<ResolvedProject> {
  const errors: LoadIssue[] = [];
  const canvases = new Map<string, LoadedCanvas>();
  const byFile = new Map<string, LoadedCanvas>();
  const failed = new Set<string>(); // ref targets that could not be read or parsed
  const loaded = new Set<string>(); // already loaded (skip re-loading)
  const ancestors = new Set<string>(); // current DFS path (detect cycles)

  const mainPath = '.archcanvas/main.yaml';
  let mainContent: string;
  try {
    mainContent = await fs.readFile(mainPath);
  } catch (err) {
    throw new ProjectLoadError('missing', `Cannot read ${mainPath}: ${reasonOf(err)}`);
  }
  let mainParsed: ReturnType<typeof parseCanvas>;
  try {
    mainParsed = parseCanvas(mainContent);
  } catch (err) {
    if (err instanceof ParseError) {
      throw new ProjectLoadError(REASON_BY_CODE[err.code], `${mainPath}: ${err.message}`);
    }
    throw err;
  }

  const root: LoadedCanvas = {
    filePath: mainPath,
    data: mainParsed.data,
    doc: mainParsed.doc,
  };
  canvases.set(ROOT_CANVAS_KEY, root);
  byFile.set(mainPath, root);

  await resolveRefs(fs, root, canvases, byFile, failed, errors, loaded, ancestors);
  validateCrossScopeRefs(byFile, failed, errors);

  return { root, canvases, byFile, errors };
}

/** '.archcanvas/svc-orders.yaml' -> 'svc-orders' */
function canvasNameOf(filePath: string): string {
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

    let content: string | undefined;
    try {
      content = await fs.readFile(filePath);
    } catch (err) {
      errors.push({
        code: 'ref-load-failed',
        severity: 'error',
        file: canvas.filePath,
        message: `Failed to load ref '${ref}': ${reasonOf(err)}`,
      });
    }

    if (content !== undefined) {
      let parsed: ReturnType<typeof parseCanvas> | undefined;
      try {
        parsed = parseCanvas(content);
      } catch (err) {
        errors.push({
          code: err instanceof ParseError ? err.code : 'file-unparseable',
          severity: 'error',
          file: filePath,
          message: err instanceof ParseError ? firstLine(err.message) : reasonOf(err),
        });
      }
      if (parsed) {
        const loadedCanvas: LoadedCanvas = {
          filePath,
          data: parsed.data,
          doc: parsed.doc,
        };
        canvases.set(node.id, loadedCanvas);
        byFile.set(filePath, loadedCanvas);
        await resolveRefs(fs, loadedCanvas, canvases, byFile, failed, errors, loaded, ancestors);
      }
    }
    if (!byFile.has(filePath)) failed.add(filePath);

    ancestors.delete(filePath); // backtrack
  }
}

function validateCrossScopeRefs(
  byFile: Map<string, LoadedCanvas>,
  failed: Set<string>,
  errors: LoadIssue[],
): void {
  for (const canvas of byFile.values()) {
    const canvasName = canvasNameOf(canvas.filePath);
    for (const edge of canvas.data.edges ?? []) {
      for (const side of ['from', 'to'] as const) {
        const endpoint = edge[side];
        if (!endpoint.node.startsWith('@')) continue;

        const slashIdx = endpoint.node.indexOf('/');
        if (slashIdx === -1) {
          errors.push({
            code: 'cross-scope-ref-unresolved',
            severity: 'error',
            file: canvas.filePath,
            message: `Invalid cross-scope ref '${endpoint.node}' in canvas '${canvasName}' — missing /nodeId`,
          });
          continue;
        }

        const refNodeId = endpoint.node.slice(1, slashIdx);
        const targetNodeId = endpoint.node.slice(slashIdx + 1);

        // Check ref-node-id exists in this canvas's nodes
        const nodes = canvas.data.nodes ?? [];
        const refNode = nodes.find((n) => n.id === refNodeId && 'ref' in n && n.ref);
        if (!refNode || !('ref' in refNode)) {
          // Agent-written YAML never passes through the engine's edge-add check.
          errors.push({
            code: 'cross-scope-ref-unresolved',
            severity: 'error',
            file: canvas.filePath,
            message: `Cross-scope ref '${endpoint.node}' — no ref node '${refNodeId}' in canvas '${canvasName}'`,
          });
          continue;
        }

        // The ref node's own file, not its id: ids repeat across parents.
        const targetFile = `.archcanvas/${refNode.ref}`;
        // A file that failed to load already has its own issue; don't cascade.
        if (failed.has(targetFile)) continue;
        const targetCanvas = byFile.get(targetFile);
        if (!targetCanvas) {
          errors.push({
            code: 'cross-scope-ref-unresolved',
            severity: 'error',
            file: canvas.filePath,
            message: `Cross-scope ref '@${refNodeId}/${targetNodeId}' — canvas '${refNode.ref}' not loaded`,
          });
          continue;
        }

        const targetNodes = targetCanvas.data.nodes ?? [];
        if (!targetNodes.some((n) => n.id === targetNodeId)) {
          errors.push({
            code: 'cross-scope-ref-unresolved',
            severity: 'error',
            file: canvas.filePath,
            message: `Cross-scope ref '@${refNodeId}/${targetNodeId}' — node '${targetNodeId}' not found in canvas '${canvasNameOf(targetCanvas.filePath)}'`,
          });
        }
      }
    }
  }
}

export async function saveCanvas(
  fs: FileSystem,
  canvas: LoadedCanvas,
): Promise<void> {
  const yamlString = serializeCanvas(canvas.data, canvas.doc);
  await fs.writeFile(canvas.filePath, yamlString);
}
