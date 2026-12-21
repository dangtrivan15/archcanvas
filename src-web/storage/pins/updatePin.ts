import { parse } from 'yaml';
import type { FileSystem } from '../../platform/fileSystem';
import { asSentence, reasonOf } from '../errorText';
import { latestCommit } from './github';
import { PinError, parsePin, parsePinTarget } from './pin';
import { ensurePin, type EnsureDeps } from './ensurePin';
import { setPinRev } from './setPinRev';
import { MAIN_PATH } from '../../core/projectFolder';

const MAIN = MAIN_PATH;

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

export interface UpdateOptions {
  /**
   * Runs right before `main.yaml` is written, after it was read again and found unchanged.
   * Throwing aborts the update with nothing written; the error is passed through as it is.
   */
  beforeWrite?: () => void | Promise<void>;
  /** Whether to download the new commit's copy once `main.yaml` is written. Default true. */
  download?: boolean;
  /**
   * Adds the caller's advice to an error from GitHub (the CLI names where it looks for a token; the web app
   * points to the CLI), before Update says what it already wrote. Default: errors pass through as they are.
   */
  explain?: (e: unknown) => unknown;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function projectsOf(text: string): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    throw new PinError('invalid', `${MAIN} cannot be parsed: ${message(e)}`);
  }
  const projects = typeof doc === 'object' && doc !== null ? (doc as { projects?: unknown }).projects : undefined;
  return typeof projects === 'object' && projects !== null && !Array.isArray(projects)
    ? (projects as Record<string, unknown>)
    : {};
}

/** Writes `next` over `text`, unless `main.yaml` no longer holds `text`. */
async function writeIfUnchanged(
  rootFs: FileSystem,
  text: string,
  next: string,
  beforeWrite: UpdateOptions['beforeWrite'],
): Promise<void> {
  const now = await rootFs.readFile(MAIN).catch(() => undefined);
  if (now !== text) {
    throw new PinError('write-failed', 'main.yaml changed while Update was running; nothing was written. Try again.');
  }
  await beforeWrite?.();
  try {
    await rootFs.writeFile(MAIN, next);
  } catch (e) {
    throw new PinError('write-failed', `could not write ${MAIN}: ${message(e)}`);
  }
}

/**
 * Moves the pin `name` of this project's own `main.yaml` to the head of its repository's default
 * branch. The file is rewritten only when the rev changes, and only if nobody else changed it
 * since it was read; the new commit's copy is then ensured unless `download` is false.
 */
export async function updatePin(
  rootFs: FileSystem,
  name: string,
  deps: EnsureDeps,
  options: UpdateOptions = {},
): Promise<UpdateResult> {
  let text: string;
  try {
    text = await rootFs.readFile(MAIN);
  } catch (err) {
    throw new PinError('invalid', `cannot read ${MAIN}: ${reasonOf(err)}`);
  }
  const projects = projectsOf(text);
  if (!Object.hasOwn(projects, name)) {
    throw new PinError('invalid', `'${name}' is not declared under projects: in this project's main.yaml`);
  }
  const entry = projects[name];
  const target = parsePinTarget(name, entry);
  const current = (entry as { rev?: unknown }).rev;
  const from = typeof current === 'string' ? current : undefined;

  const explain = options.explain ?? ((e: unknown) => e);
  let latest: { sha: string; branch: string };
  try {
    latest = await latestCommit(target, { fetch: deps.fetch, token: await deps.tokenFor(target.owner) });
  } catch (e) {
    throw explain(e);
  }
  const { sha, branch } = latest;

  const changed = from?.toLowerCase() !== sha.toLowerCase();
  if (changed) {
    let next: string;
    try {
      next = setPinRev(text, name, sha);
    } catch (e) {
      throw new PinError('invalid', `projects.${name}: ${message(e)}`);
    }
    await writeIfUnchanged(rootFs, text, next, options.beforeWrite);
  }
  if (options.download !== false) {
    try {
      await ensurePin(rootFs, parsePin(name, { ...(entry as object), rev: sha }), deps);
    } catch (thrown) {
      const e = explain(thrown);
      if (!changed || !(e instanceof PinError)) throw e;
      const back = from !== undefined ? `, or restore ${from.slice(0, 7)}` : '';
      throw new PinError(
        e.kind,
        `${asSentence(e.message)} main.yaml now pins ${sha.slice(0, 7)}; run 'archcanvas update ${name}' again${back}.`,
        e.owner,
      );
    }
  }
  return { name, ...(from !== undefined ? { from } : {}), to: sha, branch, changed };
}
