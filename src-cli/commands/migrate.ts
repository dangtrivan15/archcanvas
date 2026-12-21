// The only file that knows the old project folder name. Delete it, its test, and its
// registration in run.ts together when no project is left to move.
import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MAIN_PATH, PROJECT_API_VERSION, PROJECT_FOLDER, isProjectManifest } from '@/core/projectFolder';
import { CliError, EXIT } from '../output';
import { passedOverHint } from '../project';
import type { CommandSpec } from '../run';

const OLD_FOLDER = '.archcanvas';
const MARKER = `apiVersion: ${PROJECT_API_VERSION}`;

type Entry = 'absent' | 'link' | 'dir' | 'file' | 'other';

function entry(path: string): Entry {
  try {
    const s = lstatSync(path);
    return s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other';
  } catch {
    return 'absent';
  }
}

/** True when `<dir>/<old folder>/main.yaml` is a regular file inside a real folder; no link is followed. */
function hasOldProject(dir: string): boolean {
  return entry(join(dir, OLD_FOLDER)) === 'dir' && entry(join(dir, OLD_FOLDER, 'main.yaml')) === 'file';
}

/** True when `<dir>/archcanvas/main.yaml` is a regular, marked file inside a real folder. */
function hasNewProject(dir: string): boolean {
  if (entry(join(dir, PROJECT_FOLDER)) !== 'dir' || entry(join(dir, MAIN_PATH)) !== 'file') return false;
  try {
    return isProjectManifest(readFileSync(join(dir, MAIN_PATH), 'utf8'));
  } catch {
    return false;
  }
}

interface Located {
  root: string;
  /** True when the project at `root` already has the new layout. */
  migrated: boolean;
}

/** The folder to migrate, or the folder whose project is already in the new layout. */
function locate(cwd: string, explicit: string | undefined): Located {
  const hints: string[] = [];
  const check = (dir: string): Located | undefined => {
    if (entry(join(dir, OLD_FOLDER)) === 'link') hints.push(`; passed over ${join(dir, OLD_FOLDER)}: a symbolic link`);
    if (hasOldProject(dir)) return { root: dir, migrated: false };
    if (hasNewProject(dir)) return { root: dir, migrated: true };
    // A folder renamed by hand without the identity line is named, never marked: migrate edits only what it moves.
    hints.push(passedOverHint(dir));
    return undefined;
  };
  const hint = () => hints.join('');
  if (explicit !== undefined) {
    const dir = resolve(cwd, explicit);
    const found = check(dir);
    if (found) return found;
    throw new CliError('project-not-found', `No ArchCanvas project to migrate at ${dir}${hint()}`);
  }
  let dir = resolve(cwd);
  for (;;) {
    const found = check(dir);
    if (found) return found;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError('project-not-found', `No ArchCanvas project to migrate in ${resolve(cwd)} or any parent${hint()}`);
    }
    dir = parent;
  }
}

/** Where the identity line goes in a file that has none: after leading `%` directives and a `---` line, else first. */
function insertionLine(lines: string[]): number {
  let i = 0;
  while (i < lines.length && lines[i].startsWith('%')) i++;
  for (let j = i; j < lines.length; j++) {
    if (/^---[ \t]*(#.*)?\r?\n?$/.test(lines[j])) return j + 1;
    if (!/^[ \t]*(#.*)?\r?\n?$/.test(lines[j])) break;
  }
  return i;
}

/**
 * Puts the identity line in `main.yaml`: replaces a column-0 `apiVersion:` line, else adds one after any
 * leading directives and `---`. Line endings and a BOM stay. Applying it again gives the same text.
 */
export function markManifest(text: string): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = text.slice(bom.length);
  const eol = /\r?\n/.exec(body)?.[0] ?? '\n';
  const lines = body.split(/(?<=\n)/);
  const at = lines.findIndex((l) => l.startsWith('apiVersion:'));
  if (at >= 0) {
    lines[at] = `${MARKER}${/\r?\n$/.exec(lines[at])?.[0] ?? ''}`;
  } else {
    const k = insertionLine(lines);
    // A last line with no break needs one before the marker follows it.
    if (k > 0 && !/\n$/.test(lines[k - 1])) lines[k - 1] += eol;
    lines.splice(k, 0, `${MARKER}${eol}`);
  }
  return bom + lines.join('');
}

const TEMP_PREFIX = 'main.yaml.migrate-';

/**
 * Replaces `file` with `text` through a temp file beside it, so the file is never empty or partly written.
 * The temp file is created exclusively under a random name, so no link already there is written through.
 */
function replaceFile(file: string, text: string): void {
  const tmp = join(dirname(file), `${TEMP_PREFIX}${randomUUID()}`);
  const mode = lstatSync(file).mode & 0o7777;
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode });
    chmodSync(tmp, mode); // the umask narrows the mode given at creation
    renameSync(tmp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new CliError('usage', `${tmp} already exists; remove it, then run migrate again. Nothing was changed`);
    }
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Deletes the regular files a crashed run left beside `main.yaml`; a link is never touched. */
function removeLeftovers(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (name.startsWith(TEMP_PREFIX) && entry(join(folder, name)) === 'file') rmSync(join(folder, name), { force: true });
  }
}

export interface MigrateResult {
  root: string;
  renamed: boolean;
  vendorRemoved: boolean;
}

export const migrateCommand: CommandSpec = {
  name: 'migrate',
  summary: 'Move a project to the archcanvas/ folder (one-time)',
  flags: [],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const { root, migrated } = locate(ctx.io.cwd, ctx.args.global.root);
    if (migrated) {
      return { result: { root, renamed: false, vendorRemoved: false }, text: 'Already migrated.', exitCode: EXIT.OK };
    }
    const target = join(root, PROJECT_FOLDER);
    if (entry(target) !== 'absent') {
      throw new CliError('usage', `${target} already exists; move it aside, then run migrate again. Nothing was changed`);
    }
    // The edit comes first and gives the same text when repeated, so a run that fails before the
    // move leaves the old folder in place and can simply be run again.
    const oldMain = join(root, OLD_FOLDER, 'main.yaml');
    removeLeftovers(join(root, OLD_FOLDER));
    replaceFile(oldMain, markManifest(readFileSync(oldMain, 'utf8')));
    renameSync(join(root, OLD_FOLDER), target);
    const vendor = join(target, 'vendor');
    const vendorRemoved = entry(vendor) !== 'absent';
    rmSync(vendor, { recursive: true, force: true });

    const result: MigrateResult = { root, renamed: true, vendorRemoved };
    const text = [
      `Moved the project in ${root} to ${PROJECT_FOLDER}/ and marked ${MAIN_PATH}.`,
      ...(vendorRemoved ? [`Removed ${PROJECT_FOLDER}/vendor/; the old layout is not read.`] : []),
      'Commit the rename. Projects this one pins must be migrated too; then run `archcanvas update`.',
    ].join('\n');
    return { result, text, exitCode: EXIT.OK };
  },
};
