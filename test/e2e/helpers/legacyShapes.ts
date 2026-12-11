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
