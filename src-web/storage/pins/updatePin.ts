import { parse } from 'yaml';
import type { FileSystem } from '../../platform/fileSystem';
import { latestCommit } from './github';
import { PinError, parsePin, parsePinTarget } from './pin';
import { ensurePin, type EnsureDeps } from './ensurePin';
import { setPinRev } from './setPinRev';

const MAIN = '.archcanvas/main.yaml';

export interface UpdateResult {
  name: string;
  /** The rev before the update; absent when the entry had none. */
  from?: string;
  to: string;
  /** The default branch whose head `to` is. */
  branch: string;
  /** Whether `main.yaml` was rewritten. */
  changed: boolean;
}

function projectsOf(text: string): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    throw new PinError('invalid', `${MAIN} cannot be parsed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const projects = typeof doc === 'object' && doc !== null ? (doc as { projects?: unknown }).projects : undefined;
  return typeof projects === 'object' && projects !== null && !Array.isArray(projects)
    ? (projects as Record<string, unknown>)
    : {};
}

/**
 * Moves the pin `name` of this project's own `main.yaml` to the head of its repository's default
 * branch. The file is rewritten only when the rev changes; the new commit's copy is then ensured.
 */
export async function updatePin(rootFs: FileSystem, name: string, deps: EnsureDeps): Promise<UpdateResult> {
  let text: string;
  try {
    text = await rootFs.readFile(MAIN);
  } catch {
    throw new PinError('invalid', `cannot read ${MAIN}`);
  }
  const projects = projectsOf(text);
  if (!Object.hasOwn(projects, name)) {
    throw new PinError('invalid', `'${name}' is not declared under projects: in this project's main.yaml`);
  }
  const entry = projects[name];
  const target = parsePinTarget(name, entry);
  const current = (entry as { rev?: unknown }).rev;
  const from = typeof current === 'string' ? current : undefined;

  const { sha, branch } = await latestCommit(target, {
    fetch: deps.fetch,
    token: await deps.tokenFor(target.owner),
  });

  const changed = from?.toLowerCase() !== sha.toLowerCase();
  if (changed) {
    try {
      await rootFs.writeFile(MAIN, setPinRev(text, name, sha));
    } catch (e) {
      if (e instanceof PinError) throw e;
      throw new PinError('invalid', `projects.${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await ensurePin(rootFs, parsePin(name, { ...(entry as object), rev: sha }), deps);
  return { name, ...(from !== undefined ? { from } : {}), to: sha, branch, changed };
}
