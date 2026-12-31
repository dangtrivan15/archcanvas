import { access, constants, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Canvas, PatchCanvas } from '@/types';
import { parseCanvas, serializeCanvas, commentLines } from '@/storage/yamlCodec';
import { canvasNameOf } from '@/storage/fileResolver';
import { previewPostgresCleanup, describeRetirement, type Retirement } from '@/core/graph/postgresCleanup';
import { CliError, EXIT } from '../output';
import { openProject } from '../project';
import type { CommandContext } from '../run';
import { sameData } from './fmt';

export async function migratePostgres(ctx: CommandContext) {
  const root = ctx.root();
  if (/[\\/]archcanvas[\\/]vendor[\\/]/.test(root)) throw new CliError('usage', 'Cannot edit a downloaded base project');
  const write = ctx.args.flags.write === true;
  const { fs, view, registry, registrySources, nodeDefIssues, baseNodeDefProblems } = await openProject(root, ctx.args.global, ctx.io);
  const schema = view.chain.length > 1 ? PatchCanvas : Canvas;
  const pending: Retirement[] = [];
  const applied: Retirement[] = [];
  const skipped: (Retirement | { file: string; reason: string })[] = view.issues.map((i) => ({ file: i.file, reason: i.message }));
  for (const [resolvedFile, { data: canvas }] of view.project.byFile) {
    const name = canvasNameOf(resolvedFile);
    const file = view.patchFiles.get(name);
    try {
      const text = file ? await fs.readFile(file) : undefined;
      const own = text === undefined ? undefined : parseCanvas(text, schema).data;
      const preview = previewPostgresCleanup({
        file: file ?? resolvedFile, canvas, own, registry,
        patch: (view.writers.get(name)?.size ?? 0) > 1,
        official: (key) => ['builtin', 'official'].includes(registrySources.get(key) ?? ''),
        blocked: nodeDefIssues.length || baseNodeDefProblems.length ? 'Unresolved type definitions'
          : view.issues.some((i) => i.file === file) ? 'Resolve project errors first' : undefined,
      });
      skipped.push(...preview.skipped);
      if (!file || !own || text === undefined || !preview.pending.length || !preview.data) continue;
      const refuse = (reason: string) => skipped.push(...preview.pending.map((item) => ({ ...item, reason })));
      if (commentLines(text).length || !sameData(text, serializeCanvas(own, schema))) {
        refuse('YAML comments or data would be lost');
        continue;
      }
      const path = join(root, file);
      if (!((await stat(path)).mode & 0o222)) {
        refuse('Read-only file');
        continue;
      }
      await access(path, constants.W_OK);
      if (!write) {
        pending.push(...preview.pending);
        continue;
      }
      if (await fs.readFile(file) !== text) {
        refuse('File changed during cleanup');
        continue;
      }
      await fs.writeFile(file, serializeCanvas(preview.data, schema));
      applied.push(...preview.pending);
    } catch (error) {
      skipped.push({ file: file ?? resolvedFile, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  const lines = [
    ...pending.map((item) => 'Would remove ' + describeRetirement(item)),
    ...applied.map((item) => 'Removed ' + describeRetirement(item)),
    ...skipped.map((item) => 'Skipped ' + ('node' in item ? describeRetirement(item) : item.file + ' — ' + item.reason)),
    `${pending.length} pending, ${applied.length} applied, ${skipped.length} skipped.`,
  ];
  if (pending.length) lines.push('Run migrate --postgres-stack --write to discard these values. No technology will be selected.');
  return { result: { pending, applied, skipped }, text: lines.join('\n'), exitCode: pending.length || skipped.length ? EXIT.FINDINGS : EXIT.OK };
}
