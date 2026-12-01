import { parse } from 'yaml';
import type { ResolvedView } from '@/storage/extendsResolver';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';

const PROJECT_DIR = '.archcanvas/';

/**
 * Paths under `.archcanvas/` that the app manages and no canvas load reaches:
 * a name ending in `/` is a folder, anything else a file at the top of `.archcanvas/`.
 */
export const APP_MANAGED_PATHS: readonly string[] = [
  'main.yaml',
  'registry.lock.yaml',
  'settings.yaml',
  'decisions.yaml',
  'nodedefs/',
  'layout/',
];

function isAppManaged(file: string): boolean {
  const rel = file.slice(PROJECT_DIR.length);
  return APP_MANAGED_PATHS.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p));
}

async function isDeploymentOverlay(view: ResolvedView, file: string): Promise<boolean> {
  if (file.slice(PROJECT_DIR.length).startsWith('deployments/')) return true;
  try {
    const doc: unknown = parse(await view.chain[view.chain.length - 1].fs.readFile(file));
    return typeof doc === 'object' && doc !== null && (doc as Record<string, unknown>).kind === 'Deployment';
  } catch {
    return false;
  }
}

/**
 * `.yaml`/`.yml` files under the opened project's `.archcanvas/` that no load reached.
 * Reached means loaded as the root, a subsystem, a patch file or an added subsystem;
 * a file that was reached but failed to load already has its own issue. Only the opened
 * project is checked: a base's stray files are the base's business.
 */
export async function unreferencedFileFindings(view: ResolvedView): Promise<ValidationFinding[]> {
  const fs = view.chain[view.chain.length - 1].fs;
  const reached = new Set<string>([MAIN_CANVAS_FILE, ...view.patchFiles.values()]);
  for (const issue of view.issues) if (issue.project === undefined || issue.project === view.self) reached.add(issue.file);

  const out: ValidationFinding[] = [];
  for (const file of await fs.listFilesRecursive('.archcanvas')) {
    if (!/\.ya?ml$/.test(file) || reached.has(file) || isAppManaged(file)) continue;
    const message = (await isDeploymentOverlay(view, file))
      ? `'${file}' is a leftover deployment overlay from the pre-release format. Overlays were replaced by extends (guide section 7): move its content into patches and delete it`
      : `'${file}' is not reached from main.yaml, so it is ignored. Reference it from a ref node or a patch, or delete it`;
    out.push(integrityFinding('file-unreferenced', 'warning', message, { file }));
  }
  return out;
}
