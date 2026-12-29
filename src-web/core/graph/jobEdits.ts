import { produceWithPatches } from 'immer';
import type { Appendable, Canvas, Edge, EdgeEndpoint, InlineNode, Node, NodeJob } from '@/types';
import { hasNodeType, isZoneNode, JOB_NAME_RE, listEntries, withEntries } from '@/types';
import { edgeKeyOf } from '@/types/edgeKey';
import type { NodeDefRegistry } from '@/core/registry/core';
import { parseTypeRef } from '@/core/registry/version';
import { dropNodeEntry } from './engine';
import { defaultJobOf, endReach, implementsOf, type Resolver } from './jobs';
import type { EngineError, EngineResult } from './types';

/** An edit to which node does a job. `merge`: box `boxId` becomes job `name` of stack `stackId`. */
export type JobEdit = { kind: 'merge'; boxId: string; stackId: string; name: string };

const typeKeyOf = (type: string): string => parseTypeRef(type).typeKey;

/** A node's jobs in either list shape; a patch file's added entry may hold `{ append }`. */
const jobList = (node: Node): NodeJob[] =>
  'ref' in node ? [] : listEntries((node as { jobs?: Appendable<NodeJob> }).jobs);

/** `node` with its jobs as a plain list, which `endReach` reads. */
const withJobList = (node: InlineNode): InlineNode => ({ ...node, jobs: jobList(node) });

const nodeIn = (canvas: Canvas, id: string): Node | undefined => (canvas.nodes ?? []).find((n) => n.id === id);

const between = (a: string, b: string) => (e: Edge) =>
  (e.from.node === a && e.to.node === b) || (e.from.node === b && e.to.node === a);

const hasContent = (job: NodeJob): boolean =>
  !!job.displayName ||
  !!job.description ||
  Object.keys(job.args ?? {}).length > 0 ||
  (job.notes ?? []).length > 0 ||
  (job.codeRefs ?? []).length > 0;

/**
 * A job with nothing on it: no edge end reaches it, and it has no displayName,
 * description, args, notes or codeRefs. An edge whose other end is on
 * `ignoreNodeId` doesn't count; an edit that drops those edges passes that node.
 */
export function isUnusedJob(
  canvas: Canvas,
  node: InlineNode,
  job: NodeJob,
  registry: NodeDefRegistry,
  ignoreNodeId?: string,
): boolean {
  if (hasContent(job)) return false;
  const view = withJobList(node);
  const reaches = (end: EdgeEndpoint, other: EdgeEndpoint) => {
    if (end.node !== node.id || (ignoreNodeId !== undefined && other.node === ignoreNodeId)) return false;
    const reach = endReach(view, end, registry);
    return reach?.kind === 'job' && reach.job.name === job.name;
  };
  return !(canvas.edges ?? []).some((e) => reaches(e.from, e.to) || reaches(e.to, e.from));
}

/**
 * The stack's default job, when the box has its type and nothing uses it: the
 * merge replaces it instead of keeping an empty job beside the box's.
 */
function replacedJob(canvas: Canvas, box: Node, stack: Node, registry: NodeDefRegistry): NodeJob | undefined {
  if (!hasNodeType(box) || !hasNodeType(stack)) return undefined;
  const def = registry.resolve(typeKeyOf(stack.type));
  const dflt = def && defaultJobOf(def);
  const key = typeKeyOf(box.type);
  if (!dflt || typeKeyOf(dflt.type) !== key) return undefined;
  return jobList(stack).find(
    (j) => typeKeyOf(j.type) === key && j.name === dflt.name && isUnusedJob(canvas, stack, j, registry, box.id),
  );
}

/** The refusals of merging `boxId` into `stackId` that don't depend on the job's name. */
export function mergeRefusal(
  canvas: Canvas,
  boxId: string,
  stackId: string,
  registry: NodeDefRegistry,
): EngineError | undefined {
  const box = nodeIn(canvas, boxId);
  if (!box) return { code: 'NODE_NOT_FOUND', nodeId: boxId };
  const stack = nodeIn(canvas, stackId);
  if (!stack) return { code: 'NODE_NOT_FOUND', nodeId: stackId };
  const refuse = (reason: Extract<EngineError, { code: 'JOB_MERGE_REFUSED' }>['reason']): EngineError =>
    ({ code: 'JOB_MERGE_REFUSED', nodeId: boxId, reason });
  if (boxId === stackId) return refuse('same-node');
  if ('ref' in box) return refuse('ref');
  if (!hasNodeType(box)) return refuse('untyped');
  if (isZoneNode(box)) return refuse('zone');
  if (box.link != null) return refuse('link');
  if (jobList(box).length > 0) return refuse('has-jobs');
  const type = typeKeyOf(box.type);
  const stackDef = hasNodeType(stack) ? registry.resolve(typeKeyOf(stack.type)) : undefined;
  if (!implementsOf(stackDef).includes(type)) return { code: 'JOB_NOT_IMPLEMENTED', nodeId: stackId, type };
  return undefined;
}

/**
 * What a merge of `boxId` into `stackId` would do, for the dialog that asks for
 * the job's name: the stack's job names once its unused default job is replaced
 * (`taken`), that job's name (`replaces`), and how many box↔stack arrows go (`dropped`).
 */
export function mergePreview(
  canvas: Canvas,
  boxId: string,
  stackId: string,
  registry: NodeDefRegistry,
): { taken: string[]; replaces?: string; dropped: number } {
  const box = nodeIn(canvas, boxId);
  const stack = nodeIn(canvas, stackId);
  const replaced = box && stack ? replacedJob(canvas, box, stack, registry) : undefined;
  return {
    taken: (stack ? jobList(stack) : []).filter((j) => j !== replaced).map((j) => j.name),
    ...(replaced ? { replaces: replaced.name } : {}),
    dropped: (canvas.edges ?? []).filter(between(boxId, stackId)).length,
  };
}

const CONTENT_FIELDS = ['displayName', 'description', 'args', 'notes', 'codeRefs'] as const;

/**
 * The edges after the merge, `null` for each edge it drops. When the stack goes
 * from one job to two (it had one, and keeps it), each of its jobless ends that
 * reached that job names it. A stack that had two jobs and loses its default one
 * pins nothing: an arrow that named no job didn't reach the job that's left.
 * The box's ends move to the stack's new job, and box↔stack edges go. An edge
 * whose new key another edge already has is dropped as a duplicate.
 */
function mergedEdges(
  edges: readonly Edge[],
  box: InlineNode,
  stack: InlineNode,
  kept: NodeJob[],
  name: string,
  registry: Resolver,
): (Edge | null)[] {
  const view: InlineNode = { ...stack, jobs: kept };
  const pin = jobList(stack).length === 1 && kept.length === 1 ? kept[0].name : undefined;
  const rewrite = (end: EdgeEndpoint): EdgeEndpoint => {
    if (end.node === box.id) return { ...end, node: stack.id, job: name };
    if (pin === undefined || end.node !== stack.id || end.job !== undefined) return end;
    return endReach(view, end, registry)?.kind === 'own' ? end : { ...end, job: pin };
  };

  const isDropped = between(box.id, stack.id);
  const out = edges.map((e): Edge | null => {
    if (isDropped(e)) return null;
    const from = rewrite(e.from);
    const to = rewrite(e.to);
    return from === e.from && to === e.to ? e : { ...e, from, to };
  });

  const keyOf = (e: Edge) => edgeKeyOf(e.from, e.to);
  const held = new Set(out.flatMap((e, i) => (e !== null && e === edges[i] ? [keyOf(e)] : [])));
  return out.map((e, i) => {
    if (e === null || e === edges[i]) return e;
    const key = keyOf(e);
    if (held.has(key)) return null;
    held.add(key);
    return e;
  });
}

/**
 * Merges box `boxId` into stack `stackId` as job `name`, as one edit: the box
 * becomes the job, its arrows move to the stack with `job: name`, and the box
 * goes, with its id in every zone's lists. `patchFile` says `canvas` is a patch
 * file edited without its base, as for `removeNode`.
 */
function applyMerge(
  canvas: Canvas,
  edit: Extract<JobEdit, { kind: 'merge' }>,
  registry: NodeDefRegistry,
  opts: { patchFile?: boolean },
): EngineResult {
  const { boxId, stackId, name } = edit;
  const refused = mergeRefusal(canvas, boxId, stackId, registry);
  if (refused) return { ok: false, error: refused };
  const box = nodeIn(canvas, boxId) as InlineNode;
  const stack = nodeIn(canvas, stackId) as InlineNode;

  if (!JOB_NAME_RE.test(name)) return { ok: false, error: { code: 'JOB_NAME_INVALID', job: name } };
  const replaced = replacedJob(canvas, box, stack, registry);
  const kept = jobList(stack).filter((j) => j !== replaced);
  if (kept.some((j) => j.name === name)) {
    return { ok: false, error: { code: 'JOB_NAME_TAKEN', nodeId: stackId, job: name } };
  }

  const job: NodeJob = { type: box.type, name };
  for (const f of CONTENT_FIELDS) if (box[f] != null) Object.assign(job, { [f]: box[f] });
  const edges = mergedEdges(canvas.edges ?? [], box, stack, kept, name, registry);

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    const target = (draft.nodes ?? []).find((n) => n.id === stackId) as InlineNode;
    // The new job takes the replaced default job's place in the list.
    const jobs = replaced ? jobList(stack).map((j) => (j === replaced ? job : j)) : [...kept, job];
    target.jobs = withEntries(stack.jobs, jobs) as NodeJob[];

    dropNodeEntry(draft, boxId, opts.patchFile);
    if (edges.some((e, i) => e !== canvas.edges![i])) draft.edges = edges.filter((e): e is Edge => e !== null);
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}

export function applyJobEdit(
  canvas: Canvas,
  edit: JobEdit,
  registry: NodeDefRegistry,
  opts: { patchFile?: boolean } = {},
): EngineResult {
  return applyMerge(canvas, edit, registry, opts);
}

/**
 * A job name from a node id: lowercase, each run of other characters made `-`,
 * `job-` in front when it doesn't start with a letter, then `-2`, `-3`, … until
 * it's not in `taken`.
 */
export function proposeJobName(id: string, taken: readonly string[]): string {
  const slug = id.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  const base = slug === '' ? 'job' : /^[a-z]/.test(slug) ? slug : `job-${slug}`;
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
