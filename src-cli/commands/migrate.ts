// The default layout migration owns the old folder name and the former catch-all zone.
// The explicit PostgreSQL cleanup runs independently and never moves a project.
import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MAIN_PATH, PROJECT_API_VERSION, PROJECT_FOLDER, isProjectManifest } from '@/core/projectFolder';
import { commentLines, parseCanvas, serializeCanvas } from '@/storage/yamlCodec';
import { Canvas, PatchCanvas, isZoneNode } from '@/types';
import { CliError, EXIT } from '../output';
import { openProject, passedOverHint } from '../project';
import type { CommandContext, CommandOutcome, CommandSpec } from '../run';
import { migratePostgres } from './postgresCleanup';
import { sameData } from './fmt';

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
  defaultZone?: string;
  listed?: string[];
  /** Set when step 2 left `main.yaml` as it was; `listed` then holds the ids to add by hand. */
  left?: { reason: 'comments' | 'would-change'; lines?: number[] };
}

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `list` followed by each of `ids` it does not hold yet. */
const union = (list: readonly string[], ids: readonly string[]) => [...list, ...ids.filter((id) => !list.includes(id))];

/** Adds `ids` to `entry.contains`, in the form the entry already uses; a base zone with none gets `{ append }`. */
function addToContains(entry: Raw, ids: string[], base: boolean): void {
  const c = entry.contains;
  if (Array.isArray(c)) entry.contains = union(c as string[], ids);
  else if (isRaw(c) && Array.isArray(c.append)) entry.contains = { ...c, append: union(c.append as string[], ids) };
  else entry.contains = base ? { append: ids } : ids;
}

interface StepTwo {
  zone: string;
  listed: string[];
  lines: string[];
  /** Set when the file was left as it is, so the run reports findings. */
  left?: NonNullable<MigrateResult['left']>;
}

/** Step 2: this project's own root `default: X` becomes X's explicit list. Undefined when the file has no `default`. */
async function migrateDefaultZone(ctx: CommandContext, root: string): Promise<StepTwo | undefined> {
  const file = join(root, MAIN_PATH);
  const text = readFileSync(file, 'utf8');
  const extending = (parseCanvas(text, PatchCanvas).data as Raw).extends !== undefined;
  const parsed = parseCanvas(text, extending ? PatchCanvas : Canvas).data as Raw;
  if (!('default' in parsed)) return undefined;
  const zone = String(parsed.default);

  let project: Awaited<ReturnType<typeof openProject>>;
  try {
    project = await openProject(root, ctx.args.global, ctx.io);
  } catch (e) {
    if (e instanceof CliError) {
      throw new CliError(e.code, `${e.message}. Step 2 (default: ${zone}) wrote nothing; run migrate again once the project can be read`);
    }
    throw e;
  }

  // The catch, on the resolved root canvas: every node no zone lists, but X and zones that set a trust level.
  const nodes = project.view.project.root.data.nodes ?? [];
  const x = nodes.find((n) => n.id === zone);
  const known = x !== undefined && isZoneNode(x);
  const listed = new Set(nodes.flatMap((n) => (isZoneNode(n) ? (n.contains ?? []) : [])));
  // Zones that hold X, directly or through other zones: listing one under X would make a cycle.
  const holders = new Set<string>();
  for (let more = [zone]; more.length > 0; ) {
    const id = more.pop() as string;
    for (const n of nodes) {
      if (isZoneNode(n) && (n.contains ?? []).includes(id) && !holders.has(n.id)) {
        holders.add(n.id);
        more.push(n.id);
      }
    }
  }
  const ids = known ? nodes.filter((n) => !listed.has(n.id) && n.id !== zone && n.trust == null && !holders.has(n.id)).map((n) => n.id) : [];

  const lines: string[] = [];
  if (parsed.default === null) lines.push('Removed an empty `default:` line.');
  else if (!known) lines.push(`default: ${zone} names no zone; removed the line.`);
  else if (ids.length === 0) lines.push(`default: ${zone}: every node is already listed; removed the line.`);
  else lines.push(`default: ${zone}: added ${ids.length} node${ids.length === 1 ? '' : 's'} to ${zone}'s contains (${ids.join(', ')}); removed the line.`);

  const comments = commentLines(text);
  if (comments.length > 0) {
    const what = ids.length > 0 ? `add ${ids.join(', ')} to ${zone}'s contains, and ` : '';
    return {
      zone,
      listed: ids,
      left: { reason: 'comments', lines: comments },
      lines: [
        `Left ${MAIN_PATH}: it has YAML comments at lines ${comments.join(', ')}, which the rewrite would drop. ` +
          `Move them out, or ${what}remove the \`default: ${zone}\` line by hand, then run migrate again.`,
      ],
    };
  }

  // Like fmt: a file whose data the canonical writer would change (a tag, an integer past 2^53, a
  // non-string key, a byte that is not UTF-8) is left as it is.
  const schema = extending ? PatchCanvas : Canvas;
  if (!sameData(text, serializeCanvas(parseCanvas(text, schema).data as never, schema))) {
    const what = ids.length > 0 ? `add ${ids.join(', ')} to ${zone}'s contains, and ` : '';
    return {
      zone,
      listed: ids,
      left: { reason: 'would-change' },
      lines: [
        `Left ${MAIN_PATH}: it holds YAML the canonical form would change (a tag, an integer past 2^53, a non-string ` +
          `or repeated key, or a byte that is not UTF-8). Rewrite that part as plain values, or ${what}remove the ` +
          `\`default: ${zone}\` line by hand, then run migrate again.`,
      ],
    };
  }

  delete parsed.default;
  if (ids.length > 0) {
    const patchNodes = (extending && Array.isArray(parsed.nodes) ? parsed.nodes : undefined) as Raw[] | undefined;
    if (!extending) {
      const own = (parsed.nodes as Raw[]).find((n) => n.id === zone) as Raw;
      addToContains(own, ids, false);
    } else {
      const entry = patchNodes?.find((n) => n.id === zone);
      if (entry) addToContains(entry, ids, entry.add !== true);
      else parsed.nodes = [...(patchNodes ?? []), { id: zone, contains: { append: ids } }];
    }
  }
  replaceFile(file, serializeCanvas(parsed as never, extending ? PatchCanvas : Canvas));
  return { zone, listed: ids, lines };
}

export const migrateCommand: CommandSpec = {
  name: 'migrate',
  summary: 'Migrate project layout or preview retired database fields with --postgres-stack (--write to apply)',
  flags: [{ name: 'postgres-stack', takesValue: false }, { name: 'write', takesValue: false }],
  positionals: { min: 0, max: 0 },
  async run(ctx): Promise<CommandOutcome> {
    if (ctx.args.flags['postgres-stack']) return migratePostgres(ctx);
    if (ctx.args.flags.write) throw new CliError('usage', '--write requires --postgres-stack');
    const { root, migrated } = locate(ctx.io.cwd, ctx.args.global.root);
    const result: MigrateResult = { root, renamed: false, vendorRemoved: false };
    const lines: string[] = [];
    if (!migrated) {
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
      result.renamed = true;
      result.vendorRemoved = vendorRemoved;
      lines.push(
        `Moved the project in ${root} to ${PROJECT_FOLDER}/ and marked ${MAIN_PATH}.`,
        ...(vendorRemoved ? [`Removed ${PROJECT_FOLDER}/vendor/; the old layout is not read.`] : []),
        'Commit the rename. Projects this one pins must be migrated too; then run `archcanvas update`.',
      );
    }

    let two: StepTwo | undefined;
    try {
      two = await migrateDefaultZone(ctx, root);
    } catch (e) {
      // Step 1 is already done on disk, so any step 2 failure is reported after step 1's lines.
      if (lines.length > 0) {
        const code = typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : 'internal';
        throw new CliError(code, `${lines.join('\n')}\n${e instanceof Error ? e.message : String(e)}`);
      }
      throw e;
    }
    if (!two) {
      if (migrated) return { result, text: 'Already migrated.', exitCode: EXIT.OK };
      return { result, text: lines.join('\n'), exitCode: EXIT.OK };
    }
    result.defaultZone = two.zone;
    result.listed = two.listed;
    if (two.left) result.left = two.left;
    lines.push(...two.lines);
    if (!two.left) lines.push('Run `archcanvas validate`.');
    return { result, text: lines.join('\n'), exitCode: two.left ? EXIT.FINDINGS : EXIT.OK };
  },
};
