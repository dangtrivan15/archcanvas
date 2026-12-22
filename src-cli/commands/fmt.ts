import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { loadProject, ProjectLoadError, type ResolvedProject } from '@/storage/fileResolver';
import { commentLines, parseCanvas, serializeCanvas } from '@/storage/yamlCodec';
import { Canvas, PatchCanvas } from '@/types';
import { CliError, EXIT } from '../output';
import { commentAdvice } from '@/core/overlay/yamlComments';
import type { CommandSpec } from '../run';
import { PROJECT_FOLDER } from '@/core/projectFolder';

const VENDOR_DIR = new RegExp(`[\\\\/]${PROJECT_FOLDER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\\\/]vendor[\\\\/]`);

/** Load issues that mean an existing file could not be read as a canvas; `ref-load-failed` names it as `target`. */
const UNLOADABLE: ReadonlySet<string> = new Set(['file-unparseable', 'file-invalid', 'version-unsupported', 'ref-load-failed']);

type Left =
  | { file: string; reason: 'comments'; lines: number[] }
  | { file: string; reason: 'would-change' }
  | { file: string; reason: 'unloadable'; message: string };

/**
 * Whether `after` holds the same data as `before`, read without the conversions that
 * lose it: integers past 2^53 stay exact, map keys keep their type, sets stay sets, and
 * an unknown tag (a warning) counts as a difference. A replacement character means the
 * file had a byte that is not UTF-8, which reading it already lost.
 */
export function sameData(before: string, after: string): boolean {
  if (before.includes('\uFFFD')) return false;
  const read = (text: string) => {
    const doc = parseDocument(text, { intAsBigInt: true });
    if (doc.errors.length > 0 || doc.warnings.length > 0) return undefined;
    // Exact integers that fit a number compare equal to the same number written as 1.0.
    return doc.toJS({
      mapAsMap: true,
      reviver: (_key, value) => (typeof value === 'bigint' && Number.isSafeInteger(Number(value)) ? Number(value) : value),
    });
  };
  const a = read(before);
  return a !== undefined && isDeepStrictEqual(a, read(after));
}

export interface FmtResult {
  formatted: string[];
  unchanged: number;
  left: Left[];
}

function render(r: FmtResult, patch: boolean): string {
  const lines = [
    ...r.formatted.map((file) => `formatted ${file}`),
    ...r.left.map((l) =>
      l.reason === 'comments'
        ? `left ${l.file}: ${l.lines.length === 1 ? 'a YAML comment at line' : 'YAML comments at lines'} ${l.lines.join(', ')}. ` +
          `${commentAdvice(patch)}, then run fmt again`
        : l.reason === 'would-change'
          ? `left ${l.file}: it holds YAML the canonical form would change (a tag, an integer past 2^53, a non-string ` +
            'or repeated key, or a byte that is not UTF-8). Rewrite that part as plain values, then run fmt again'
          : `left ${l.file}: ${l.message}`,
    ),
  ];
  const counts = [`${r.formatted.length} formatted`, `${r.unchanged} unchanged`];
  if (r.left.length > 0) counts.push(`${r.left.length} left`);
  return [...lines, counts.join(', ')].join('\n');
}

/**
 * Rewrites the opened project's own canvas files in the one form the app saves: the
 * same loader, serializer and schema as an app save, so the output is the app's by
 * construction. It never changes data, so a file with YAML comments (which that form
 * cannot hold) is left as it is and listed for its author to move them.
 */
export const fmtCommand: CommandSpec = {
  name: 'fmt',
  summary: "Rewrite this project's canvas files in the form the app saves; files with YAML comments are listed, not changed",
  flags: [],
  positionals: { min: 0, max: 0 },
  async run(ctx) {
    const root = ctx.root();
    if (VENDOR_DIR.test(root)) {
      throw new CliError('usage', `${root} is a downloaded copy under archcanvas/vendor/, which is never edited; run fmt in your own project`);
    }
    const fs = new NodeFileSystem(root);
    let project: ResolvedProject;
    try {
      project = await loadProject(fs);
    } catch (e) {
      if (e instanceof ProjectLoadError) throw new CliError('project-unloadable', e.message);
      throw e;
    }

    const schema = project.extends ? PatchCanvas : Canvas;
    const result: FmtResult = { formatted: [], unchanged: 0, left: [] };
    const files = [...project.byFile.keys()].sort((a, b) => a.localeCompare(b));
    for (const file of files) {
      // The text read here is what gets written: a change that landed after the load is kept.
      let text: string;
      let canonical: string;
      try {
        text = await fs.readFile(file);
        const lines = commentLines(text);
        if (lines.length > 0) {
          result.left.push({ file, reason: 'comments', lines });
          continue;
        }
        canonical = serializeCanvas(parseCanvas(text, schema).data, schema);
      } catch (e) {
        result.left.push({ file, reason: 'unloadable', message: e instanceof Error ? e.message : String(e) });
        continue;
      }
      if (canonical === text) {
        result.unchanged++;
        continue;
      }
      if (!sameData(text, canonical)) {
        result.left.push({ file, reason: 'would-change' });
        continue;
      }
      await fs.writeFile(file, canonical);
      result.formatted.push(file);
    }
    for (const issue of project.errors) {
      if (!UNLOADABLE.has(issue.code)) continue;
      result.left.push({ file: issue.code === 'ref-load-failed' ? (issue.target ?? issue.file) : issue.file, reason: 'unloadable', message: issue.message });
    }
    result.left.sort((a, b) => a.file.localeCompare(b.file));

    return { result, text: render(result, !!project.extends), exitCode: result.left.length > 0 ? EXIT.FINDINGS : EXIT.OK };
  },
};
