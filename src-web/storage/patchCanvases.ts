import { MAIN_CANVAS_FILE, type ResolvedProject } from './fileResolver';
import { isBaseNode, type Combined } from '../core/graph/combined';
import { projectPath } from '../core/projectFolder';

/**
 * Whether the app holds canvas `canvasId` of an extending project as a patch
 * file. The root is a patch, and so is each subsystem a patch reaches through a
 * ref node without `add: true` (this project's patch for a base subsystem). A
 * subsystem the project adds (`add: true`) is a full canvas, and so is
 * everything below it. Without `extends`, no canvas is a patch.
 */
export function isPatchCanvas(project: ResolvedProject, canvasId: string): boolean {
  const file = project.canvases.get(canvasId)?.filePath;
  return file !== undefined && patchFiles(project).has(file);
}

function patchFiles(project: ResolvedProject): Set<string> {
  const out = new Set<string>();
  if (!project.extends) return out;
  const visit = (file: string) => {
    if (out.has(file)) return;
    out.add(file);
    for (const node of project.byFile.get(file)?.data.nodes ?? []) {
      if ('ref' in node && typeof node.ref === 'string' && node.add !== true) visit(projectPath(node.ref));
    }
  };
  visit(MAIN_CANVAS_FILE);
  return out;
}

/**
 * Whether `node` in canvas `canvasId` belongs to the base: its position is the
 * base's, so the app never writes one on its behalf. With the canvas's combined
 * view that is decided by origin (an entry that enriches or replaces a base node
 * is base-owned, an added one is not); an entry the combined view does not hold,
 * and every canvas without one, follows the `add` rule.
 */
export function isBaseOwnedEntry(
  project: ResolvedProject,
  canvasId: string,
  node: { id?: string; add?: boolean },
  combined?: Combined,
): boolean {
  if (combined && node.id !== undefined && combined.provenance.nodes.has(node.id)) {
    return isBaseNode(combined, node.id);
  }
  return node.add !== true && isPatchCanvas(project, canvasId);
}

/** Whether some canvas of this project names `file` (a path under the project root) in a `ref`, with or without `add: true`. */
export function isReferenced(project: ResolvedProject, file: string): boolean {
  for (const canvas of project.byFile.values()) {
    for (const node of canvas.data.nodes ?? []) {
      if ('ref' in node && typeof node.ref === 'string' && projectPath(node.ref) === file) return true;
    }
  }
  return false;
}
