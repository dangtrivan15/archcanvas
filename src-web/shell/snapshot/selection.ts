// Which picked files make up a project copy. Decided from paths alone; the only files read are main.yaml ones.
import { parse } from 'yaml';
import { NO_PROJECT_TEXT, NOT_A_PROJECT_TEXT } from '../../platform/projectSource';
import { MAX_BYTES, MAX_FILES } from '../../storage/pins/github';
import { PinError, copyDir, parsePin, type Pin } from '../../storage/pins/pin';
import { PROJECT_FOLDER, isProjectManifest } from '../../core/projectFolder';

/** `path` is relative to the copy's root and starts with `archcanvas/`. */
export interface PickedFile {
  path: string;
  file: File;
}

export type Selection = { ok: true; name: string; files: PickedFile[] } | { ok: false; reason: string };

const MAIN = `${PROJECT_FOLDER}/main.yaml`;
const VENDOR = `${PROJECT_FOLDER}/vendor/`;
const MB = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `bytes` as text when they are UTF-8, else null. The app reads `archcanvas/` only as text. `keepBom` keeps a
 * leading byte-order mark, so writing the text back gives the same bytes.
 */
export function utf8Text(bytes: Uint8Array, keepBom = false): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: keepBom }).decode(bytes);
  } catch {
    return null;
  }
}

/** A main.yaml's top-level mapping, or null when it doesn't parse to one: opening the copy reports that file. */
export function mainMapping(text: string): Record<string, unknown> | null {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return null;
  }
  return isRecord(doc) ? doc : null;
}

/** The pins under `projects:`. An entry that isn't a valid pin names no revision, so it is left out. */
function pinsOf(doc: Record<string, unknown> | null): Pin[] {
  const projects = doc?.projects;
  if (!isRecord(projects)) return [];
  const pins: Pin[] = [];
  for (const [name, entry] of Object.entries(projects)) {
    try {
      pins.push(parsePin(name, entry));
    } catch (err) {
      if (!(err instanceof PinError)) throw err;
    }
  }
  return pins;
}

/**
 * Where the project sits in the pick. `<input webkitdirectory>` paths start with the picked folder's name.
 * `strip` is what is cut off so paths start at `archcanvas/`: the folder's name for a repo folder,
 * nothing when the `archcanvas` folder itself was picked. A candidate counts only when its main.yaml
 * carries the project marker; a repo folder is tried before the `archcanvas` folder itself, so a repo that is
 * named `archcanvas` resolves to the repo. `unmarked`: there was a candidate main.yaml, but none with the marker.
 */
async function locate(files: File[]): Promise<{ folder: string; strip: string } | 'unmarked' | null> {
  let direct: File | undefined;
  let repoFolder: string | undefined;
  let repoMain: File | undefined;
  for (const file of files) {
    const rel = file.webkitRelativePath ?? '';
    if (rel === MAIN) direct = file;
    const slash = rel.indexOf('/');
    if (repoMain === undefined && slash > 0 && rel.slice(slash + 1) === MAIN) {
      repoFolder = rel.slice(0, slash);
      repoMain = file;
    }
  }
  if (repoMain && repoFolder !== undefined && isProjectManifest(await repoMain.text())) {
    return { folder: repoFolder, strip: `${repoFolder}/` };
  }
  if (direct && isProjectManifest(await direct.text())) return { folder: PROJECT_FOLDER, strip: '' };
  return repoMain || direct ? 'unmarked' : null;
}

/** The vendor folders of every pin main.yaml declares, and of each kept base's own pins, transitively. */
async function referencedCopies(byPath: Map<string, File>, main: Record<string, unknown> | null): Promise<string[]> {
  const dirs = new Set<string>();
  const queue = pinsOf(main);
  for (let pin = queue.shift(); pin; pin = queue.shift()) {
    const dir = copyDir(pin);
    if (dirs.has(dir)) continue;
    dirs.add(dir);
    const baseMain = byPath.get(`${dir}/${MAIN}`);
    if (baseMain) queue.push(...pinsOf(mainMapping(await baseMain.text())));
  }
  return [...dirs].map((dir) => `${dir}/`);
}

/** Why this path can't be stored as it is, or null. */
function nameProblem(path: string): string | null {
  if (path.includes('\\')) {
    return `"${path}" has a backslash (\\) in its name, which a copy can't hold. Rename it and pick the folder again.`;
  }
  if (path.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    return `"${path}" has a name a copy can't hold. Rename it and pick the folder again.`;
  }
  return null;
}

/**
 * The files to copy from a picked folder: its `archcanvas/**`, and under `vendor/` only the revisions the
 * project's pins reach. Accepts a folder holding `archcanvas/main.yaml`, or the `archcanvas` folder itself.
 */
export async function selectProjectFiles(files: File[]): Promise<Selection> {
  const at = await locate(files);
  if (!at) return { ok: false, reason: NO_PROJECT_TEXT };
  if (at === 'unmarked') return { ok: false, reason: NOT_A_PROJECT_TEXT };

  const prefix = `${at.strip}${PROJECT_FOLDER}/`;
  const byPath = new Map<string, File>();
  for (const file of files) {
    const rel = file.webkitRelativePath ?? '';
    if (rel.startsWith(prefix)) byPath.set(rel.slice(at.strip.length), file);
  }

  // A copy leaves out files that aren't text; without main.yaml it would be no project at all.
  const mainText = utf8Text(new Uint8Array(await byPath.get(MAIN)!.arrayBuffer()));
  if (mainText === null) {
    return { ok: false, reason: `${MAIN} isn't UTF-8 text, so ArchCanvas can't read this project.` };
  }
  const main = mainMapping(mainText);
  const copies = await referencedCopies(byPath, main);
  const picked: PickedFile[] = [];
  for (const [path, file] of byPath) {
    if (path.startsWith(VENDOR) && !copies.some((dir) => path.startsWith(dir))) continue;
    picked.push({ path, file });
  }

  for (const { path } of picked) {
    const problem = nameProblem(path);
    if (problem) return { ok: false, reason: problem };
  }
  if (picked.length > MAX_FILES) {
    return { ok: false, reason: `This project has ${picked.length} files; a copy holds at most ${MAX_FILES}.` };
  }
  const bytes = picked.reduce((sum, { file }) => sum + file.size, 0);
  if (bytes > MAX_BYTES) {
    return {
      ok: false,
      reason: `This project's files come to ${(bytes / MB).toFixed(1)} MB; a copy holds at most ${MAX_BYTES / MB} MB.`,
    };
  }

  const project = main?.project;
  const named = isRecord(project) && typeof project.name === 'string' ? project.name.trim() : '';
  return { ok: true, name: named || at.folder, files: picked };
}
