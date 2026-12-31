import { isScalar, parseDocument, visit } from 'yaml';
import { previewPostgresCleanup } from '@/core/graph/postgresCleanup';
import type { Session } from '@/session';
import type { Canvas } from '@/types';
import { isPatchCanvas } from '@/storage/patchCanvases';
import { commentLines } from '@/storage/yamlCodec';
import { contentHash } from '@/storage/contentHash';
import { getCombined } from './combinedCanvas';

export function reviewCleanup(session: Session, canvasId: string) {
  const { project } = session.file.getState();
  const { registry, inherited, projectLocalKeys, remoteInstalledKeys, loadErrors } = session.types.getState();
  if (!project || !registry) return;
  const loaded = project.canvases.get(canvasId);
  const combined = getCombined(session, canvasId);
  const canvas = combined?.canvas ?? loaded?.data;
  if (!canvas || (project.extends && !combined)) return;
  const plan = previewPostgresCleanup({
    file: loaded?.filePath ?? canvasId, canvas, own: loaded?.data, patch: isPatchCanvas(project, canvasId),
    registry,
    official: (key) => !projectLocalKeys.has(key) && !remoteInstalledKeys.has(key) && inherited.get(key) !== registry.resolve(key),
    blocked: !session.canEdit(canvasId).ok ? 'Read-only project or canvas'
      : loadErrors.length || combined?.issues.length ? 'Resolve loading issues first' : undefined,
  });
  if (!plan.pending.length && !plan.skipped.length) return;
  return { ...plan, canvasId, loaded, canvas, registry };
}

type Review = NonNullable<ReturnType<typeof reviewCleanup>>;

// App saves rewrite YAML. Refuse edits that would discard anything outside the preview.
function unsafeYaml(text: string) {
  if (commentLines(text).length) return 'Move YAML comments out of the file before applying this fix.';
  const doc = parseDocument(text, { intAsBigInt: true });
  let unsafe = text.includes('\uFFFD') || doc.errors.length > 0 || doc.warnings.length > 0;
  visit(doc, {
    Pair(_, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== 'string') unsafe = true;
    },
    Scalar(_, scalar) {
      if (scalar.tag || (typeof scalar.value === 'bigint' && !Number.isSafeInteger(Number(scalar.value)))) unsafe = true;
    },
    Collection(_, node) {
      if (node.tag) unsafe = true;
    },
    Alias() { unsafe = true; },
  });
  return unsafe ? 'Saving this YAML could change unrelated data. Edit the file manually.' : undefined;
}

export async function acceptCleanup(session: Session, review: Review): Promise<string | undefined> {
  const { loaded, canvasId, patches, inversePatches, data } = review;
  const { fs } = session.file.getState();
  const stale = 'The canvas or its types changed. Review the removals again.';
  if (!loaded || !data || !patches.length || !session.canEdit(canvasId).ok) return stale;
  if (fs && loaded.filePath && loaded.diskHash !== undefined) {
    try {
      const text = await fs.readFile(loaded.filePath);
      if (contentHash(text) !== loaded.diskHash) return stale;
      const problem = unsafeYaml(text);
      if (problem) return problem;
    } catch {
      return 'Could not check the source file. No changes made.';
    }
  }
  const current = reviewCleanup(session, canvasId);
  if (current?.loaded !== loaded || current.canvas !== review.canvas || current.registry !== review.registry
      || current.pending.length !== review.pending.length || !session.canEdit(canvasId).ok) return stale;
  session.file.getState().updateCanvasData(canvasId, data as Canvas);
  session.history.getState().pushPatches(canvasId, patches, inversePatches);
  session.validation.getState().runValidation(canvasId);
}
