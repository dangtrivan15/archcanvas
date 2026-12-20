import { parse } from 'yaml';
import type { ProjectHandle, ResolvedView } from '@/storage/extendsResolver';
import { MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { PROJECT_FOLDER, projectPath } from '@/core/projectFolder';

const PROJECT_DIR = projectPath('');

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
  'vendor/',
];

function isAppManaged(file: string): boolean {
  const rel = file.slice(PROJECT_DIR.length);
  return APP_MANAGED_PATHS.some((p) => (p.endsWith('/') ? rel.startsWith(p) : rel === p));
}

type Fs = ProjectHandle['fs'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readYaml(fs: Fs, file: string): Promise<unknown> {
  try {
    return parse(await fs.readFile(file));
  } catch {
    return undefined;
  }
}

/** A folder named `deployments` at any depth, or `kind: Deployment`, marks a pre-release overlay. */
async function isDeploymentOverlay(fs: Fs, file: string): Promise<boolean> {
  if (file.slice(PROJECT_DIR.length).split('/').slice(0, -1).includes('deployments')) return true;
  const doc = await readYaml(fs, file);
  return isObj(doc) && doc.kind === 'Deployment';
}

/**
 * The files a ref node in `files` names. Each is reached even when the load then
 * skipped it (`patch-ref-conflict`) or never got to it (its base subsystem failed
 * to load): those cases have their own findings.
 */
async function namedByRefs(fs: Fs, files: Iterable<string>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const file of files) {
    const doc = await readYaml(fs, file);
    const nodes = isObj(doc) ? doc.nodes : undefined;
    if (!Array.isArray(nodes)) continue;
    for (const n of nodes) if (isObj(n) && typeof n.ref === 'string') out.add(`${PROJECT_DIR}${n.ref}`);
  }
  return out;
}

/**
 * `.yaml`/`.yml` files under the opened project's `.archcanvas/` that no load reached.
 * Reached means loaded as the root, a subsystem, a patch file or an added subsystem,
 * or named by a ref node in one of the opened project's own files, following refs
 * through files that never loaded; a file that was reached but failed to load
 * already has its own issue. Only the opened project is
 * checked: a base's stray files are the base's business. A folder that can't be
 * listed skips the rule.
 */
export async function unreferencedFileFindings(view: ResolvedView): Promise<ValidationFinding[]> {
  const fs = view.chain[view.chain.length - 1].fs;
  let files: string[];
  try {
    files = await fs.listFilesRecursive(PROJECT_FOLDER);
  } catch {
    return [];
  }
  const reached = new Set<string>([MAIN_CANVAS_FILE, ...view.patchFiles.values()]);
  for (const issue of view.issues) if (issue.project === undefined || issue.project === view.self) reached.add(issue.file);
  // Follow refs to a fixed point, so a file below one that never loaded still counts as reached.
  let frontier: Set<string> = reached;
  while (frontier.size > 0) {
    const next = new Set<string>();
    for (const file of await namedByRefs(fs, frontier)) if (!reached.has(file)) next.add(file);
    for (const file of next) reached.add(file);
    frontier = next;
  }

  const out: ValidationFinding[] = [];
  for (const file of files) {
    if (!/\.ya?ml$/.test(file) || reached.has(file) || isAppManaged(file)) continue;
    const message = (await isDeploymentOverlay(fs, file))
      ? `'${file}' is a leftover deployment overlay from the pre-release format. Overlays were replaced by extends (guide section 7): move its content into patches and delete it`
      : `'${file}' is not reached from main.yaml, so it is ignored. Reference it from a ref node or a patch, or delete it`;
    out.push(integrityFinding('file-unreferenced', 'warning', message, { file }));
  }
  return out;
}
