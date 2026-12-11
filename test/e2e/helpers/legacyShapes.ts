import type { Page } from '@playwright/test';
import { openMemoryProject } from './memoryProject';

/**
 * Outlines no built-in type uses any more, though a custom type still may. Tests that need one
 * declare it as a project-local NodeDef (`.archcanvas/nodedefs/`), as a user would.
 */
export const LEGACY_SHAPES = ['hexagon', 'parallelogram', 'cloud', 'document', 'diamond'] as const;

const NODEDEFS_DIR = '.archcanvas/nodedefs/';

/**
 * Project files declaring one NodeDef per outline, typed `<namespace>/<shape>` with `shape: <shape>`.
 * The namespace decides the node's colours: `legacy` gets none, a built-in one (`compute`, …) its tint.
 */
export function legacyShapeFiles(
  namespace = 'legacy',
  shapes: readonly string[] = LEGACY_SHAPES,
): Record<string, string> {
  return Object.fromEntries(
    shapes.map((shape) => [
      `${NODEDEFS_DIR}${namespace}-${shape}.yaml`,
      `kind: NodeDef
apiVersion: v1
metadata:
  name: ${shape}
  namespace: ${namespace}
  version: 1.0.0
  displayName: ${shape}
  description: A custom type drawn with the ${shape} outline.
  icon: Boxes
  shape: ${shape}
spec: {}
`,
    ]),
  );
}

/**
 * Opens a memory project whose nodes use its own NodeDefs, once the registry holds them.
 *
 * The canvas maps a project's nodes when the project opens and does not map them again when the
 * registry finishes loading the project's NodeDefs, so nodes of those types would stay
 * "Unknown type". The project is opened once to load its types, then again to draw its nodes.
 */
export async function openWithLocalTypes(page: Page, files: Record<string, string>, name = 'project'): Promise<void> {
  const typeCount = Object.keys(files).filter((path) => path.startsWith(NODEDEFS_DIR)).length;
  await openMemoryProject(page, files, name);
  await page.waitForFunction((count) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const registry = (window as any).__archcanvas_registryStore__.getState();
    return registry.status === 'ready' && registry.projectLocalCount === count;
  }, typeCount);
  await openMemoryProject(page, files, name);
}
