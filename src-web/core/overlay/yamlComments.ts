import type { ResolvedView } from '@/storage/extendsResolver';
import { commentLines } from '@/storage/yamlCodec';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';

/**
 * What to do with a YAML comment. In a patch file a `description` replaces the base's text
 * in the combined view, so only one the file already sets is a safe home.
 */
export function commentAdvice(patch: boolean): string {
  return patch
    ? "Move what a reader needs into a description this file already sets (a new one in a patch file replaces the base's text in the combined view), or delete them"
    : "Move what a reader needs into a description (the canvas's, a node's or an entity's), or delete them";
}

/**
 * YAML comments in the opened project's own canvas files, one finding per file. The app
 * and `archcanvas fmt` write files without comments, so a comment is lost on the next
 * save; the finding tells the author to move it first. A base's files are the base's business.
 */
export async function yamlCommentFindings(view: ResolvedView): Promise<ValidationFinding[]> {
  const fs = view.chain[view.chain.length - 1].fs;
  const advice = commentAdvice(view.chain.length > 1);
  const out: ValidationFinding[] = [];
  for (const file of [...new Set(view.patchFiles.values())].sort()) {
    let text: string;
    try {
      text = await fs.readFile(file);
    } catch {
      continue;
    }
    const lines = commentLines(text);
    if (lines.length === 0) continue;
    const what = lines.length === 1 ? `a YAML comment (line ${lines[0]})` : `YAML comments (lines ${lines.join(', ')})`;
    const message = `'${file}' has ${what}. The app and archcanvas fmt write files without comments. ${advice}`;
    out.push(integrityFinding('yaml-comment', 'info', message, { file }));
  }
  return out;
}
