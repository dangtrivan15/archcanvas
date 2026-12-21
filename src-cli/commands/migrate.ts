// The only file that knows the old project folder name. Delete it, its test, and its
// registration in run.ts together when no project is left to move.
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MAIN_PATH, PROJECT_API_VERSION, PROJECT_FOLDER, isProjectManifest } from '@/core/projectFolder';
import { CliError, EXIT } from '../output';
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

/** The folder to migrate, or `'migrated'` when the nearest project is already in the new layout. */
function locate(cwd: string, explicit: string | undefined): string | 'migrated' {
  const check = (dir: string) => (hasOldProject(dir) ? dir : hasNewProject(dir) ? ('migrated' as const) : undefined);
  if (explicit !== undefined) {
    const dir = resolve(cwd, explicit);
    const found = check(dir);
    if (found) return found === 'migrated' ? 'migrated' : dir;
    throw new CliError('project-not-found', `No ArchCanvas project to migrate at ${dir}`);
  }
  let dir = resolve(cwd);
  for (;;) {
    const found = check(dir);
    if (found) return found === 'migrated' ? 'migrated' : dir;
    const parent = dirname(dir);
    if (parent === dir) throw new CliError('project-not-found', `No ArchCanvas project to migrate in ${resolve(cwd)} or any parent`);
    dir = parent;
  }
}

/** Puts the identity line in `main.yaml`: replaces a column-0 `apiVersion:` line, else adds one first. Line endings and a BOM stay. */
export function markManifest(text: string): string {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  const eol = /\r?\n/.exec(body)?.[0] ?? '\n';
  const lines = body.split(/(?<=\n)/);
  const at = lines.findIndex((l) => l.startsWith('apiVersion:'));
  if (at < 0) return `${bom}${MARKER}${eol}${body}`;
  const end = /\r?\n$/.exec(lines[at])?.[0] ?? '';
  lines[at] = `${MARKER}${end}`;
  return bom + lines.join('');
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
    const found = locate(ctx.io.cwd, ctx.args.global.root);
    if (found === 'migrated') {
      const root = resolve(ctx.io.cwd, ctx.args.global.root ?? '.');
      return { result: { root, renamed: false, vendorRemoved: false }, text: 'Already migrated.', exitCode: EXIT.OK };
    }
    const root = found;
    const target = join(root, PROJECT_FOLDER);
    if (entry(target) !== 'absent') {
      throw new CliError('usage', `${target} already exists; move it aside, then run migrate again. Nothing was changed`);
    }
    renameSync(join(root, OLD_FOLDER), target);
    const main = join(root, MAIN_PATH);
    writeFileSync(main, markManifest(readFileSync(main, 'utf8')));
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
