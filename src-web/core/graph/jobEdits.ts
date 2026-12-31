import { produceWithPatches } from 'immer';
import type { Appendable, Canvas, Edge, EdgeEndpoint, InlineNode, Node, NodeJob, Position } from '@/types';
import { hasNodeType, isAppend, isZoneNode, JOB_NAME_RE, listEntries, withEntries } from '@/types';
import { edgeKeyOf } from '@/types/edgeKey';
import { parseTypeRef } from '@/core/registry/version';
import { dropNodeEntry } from './engine';
import { defaultJobOf, endReach, implementsOf, type Resolver } from './jobs';
import type { EngineError, EngineResult } from './types';

/**
 * An edit to which node does a job, applied by `applyJobEdit` as one undo step.
 * - `merge`: box `boxId` becomes job `name` of stack `stackId`.
 * - `move`: job `job` of `fromId` becomes job `name` of `toId`.
 * - `split`: job `job` of `nodeId` becomes box `newId`, at `position`.
 * - `rename`: job `job` of `nodeId` is named `name`.
 */
export type JobEdit =
  | { kind: 'merge'; boxId: string; stackId: string; name: string }
  | { kind: 'move'; fromId: string; job: string; toId: string; name: string }
  | { kind: 'split'; nodeId: string; job: string; newId: string; position?: Position; zoneId?: string | null }
  | { kind: 'rename'; nodeId: string; job: string; name: string };

const typeKeyOf = (type: string): string => parseTypeRef(type).typeKey;

/** A node's jobs in either list shape; a patch file's added entry may hold `{ append }`. */
const jobList = (node: Node): NodeJob[] =>
  'ref' in node ? [] : listEntries((node as { jobs?: Appendable<NodeJob> }).jobs);

/** `node` with its jobs as a plain list, which `endReach` reads. */
const withJobList = (node: Node): Node => ('ref' in node ? node : { ...node, jobs: jobList(node) });

const nodeIn = (canvas: Canvas, id: string): Node | undefined => (canvas.nodes ?? []).find((n) => n.id === id);

const findJob = (node: Node, job: string): NodeJob | undefined => jobList(node).find((j) => j.name === job);

const between = (a: string, b: string) => (e: Edge) =>
  (e.from.node === a && e.to.node === b) || (e.from.node === b && e.to.node === a);

/** Whether `end` is on `node` and reaches its job `job`. */
function reachesJob(node: Node, end: EdgeEndpoint, job: string, registry: Resolver): boolean {
  if (end.node !== node.id) return false;
  const reach = endReach(withJobList(node), end, registry);
  return reach?.kind === 'job' && reach.job.name === job;
}

const hasContent = (job: NodeJob): boolean =>
  !!job.displayName ||
  !!job.description ||
  Object.keys(job.args ?? {}).length > 0 ||
  (job.notes ?? []).length > 0 ||
  (job.codeRefs ?? []).length > 0;

/**
 * A job with nothing on it: no edge end reaches it, and it has no displayName,
 * description, args, notes or codeRefs.
 */
export function isUnusedJob(canvas: Canvas, node: InlineNode, job: NodeJob, registry: Resolver): boolean {
  if (hasContent(job)) return false;
  const reaches = (end: EdgeEndpoint) => reachesJob(node, end, job.name, registry);
  return !(canvas.edges ?? []).some((e) => reaches(e.from) || reaches(e.to));
}

const implementsType = (node: Node, type: string, registry: Resolver): boolean =>
  implementsOf(hasNodeType(node) ? registry.resolve(typeKeyOf(node.type)) : undefined).includes(type);

/**
 * The stack's default job, when the job landing on it has its type and nothing
 * uses it: the edit replaces it instead of keeping an empty job beside the new
 * one. An edge the edit drops (`dropped`) isn't a use.
 */
function replacedJob(
  canvas: Canvas,
  type: string,
  stack: Node,
  registry: Resolver,
  dropped: (e: Edge) => boolean,
): NodeJob | undefined {
  if (!hasNodeType(stack)) return undefined;
  const def = registry.resolve(typeKeyOf(stack.type));
  const dflt = def && defaultJobOf(def);
  const key = typeKeyOf(type);
  if (!dflt || typeKeyOf(dflt.type) !== key) return undefined;
  const left: Canvas = { ...canvas, edges: (canvas.edges ?? []).filter((e) => !dropped(e)) };
  return jobList(stack).find((j) => typeKeyOf(j.type) === key && j.name === dflt.name && isUnusedJob(left, stack, j, registry));
}

/** `name` as a job of `nodeId` whose other jobs are `others`: invalid, taken, or fine. */
function nameRefusal(nodeId: string, name: string, others: readonly NodeJob[]): EngineError | undefined {
  if (!JOB_NAME_RE.test(name)) return { code: 'JOB_NAME_INVALID', job: name };
  if (others.some((j) => j.name === name)) return { code: 'JOB_NAME_TAKEN', nodeId, job: name };
  return undefined;
}

/** The stack's jobs with `job` in the place of the default job it replaces, or last. */
function placeJob(stack: Node, replaced: NodeJob | undefined, job: NodeJob): NodeJob[] {
  const jobs = jobList(stack);
  return replaced ? jobs.map((j) => (j === replaced ? job : j)) : [...jobs, job];
}

/**
 * Rewrites the stack's ends as a job lands on it. When it goes from one job to two
 * (it had one, and keeps it), each jobless end that reached that job names it.
 * Own-port ends stay jobless. A stack that had two jobs and loses its default one
 * pins nothing: an arrow that named no job didn't reach the job that's left.
 */
function pinOnLanding(stack: InlineNode, kept: NodeJob[], registry: Resolver): (end: EdgeEndpoint) => EdgeEndpoint {
  const pin = jobList(stack).length === 1 && kept.length === 1 ? kept[0].name : undefined;
  const view: InlineNode = { ...stack, jobs: kept };
  return (end) => {
    if (pin === undefined || end.node !== stack.id || end.job !== undefined) return end;
    return endReach(view, end, registry)?.kind === 'own' ? end : { ...end, job: pin };
  };
}

/**
 * `edges` with each end rewritten, `null` for each edge `dropped` says goes. An
 * edge whose new key another edge already has is dropped as a duplicate, so no
 * two edges end up with one key.
 */
function rekeyedEdges(
  edges: readonly Edge[],
  rewrite: (end: EdgeEndpoint) => EdgeEndpoint,
  dropped: (e: Edge) => boolean = () => false,
): (Edge | null)[] {
  const out = edges.map((e): Edge | null => {
    if (dropped(e)) return null;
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

/** Writes `rekeyed` (from `rekeyedEdges` over `canvas`) when an edge changed, so a file without `edges` gains none. */
function writeEdges(draft: Canvas, canvas: Canvas, rekeyed: (Edge | null)[]): void {
  if (rekeyed.some((e, i) => e !== canvas.edges![i])) draft.edges = rekeyed.filter((e): e is Edge => e !== null);
}

const draftNode = (draft: Canvas, id: string) => (draft.nodes ?? []).find((n) => n.id === id) as InlineNode;

/** Writes `jobs` to `node` in the shape its list has; a plain list left empty goes. */
function writeJobs(node: InlineNode, jobs: NodeJob[]): void {
  const original = (node as { jobs?: Appendable<NodeJob> }).jobs;
  if (jobs.length === 0 && !isAppend(original)) delete node.jobs;
  else node.jobs = withEntries(original, jobs) as NodeJob[];
}

function edited(canvas: Canvas, recipe: (draft: Canvas) => void): EngineResult {
  const [data, patches, inversePatches] = produceWithPatches(canvas, recipe);
  return { ok: true, data, patches, inversePatches, warnings: [] };
}

const CONTENT_FIELDS = ['displayName', 'description', 'args', 'notes', 'codeRefs'] as const;

/** The content fields `from` sets: what a box and a job both carry. */
function contentOf(from: InlineNode | NodeJob): Pick<NodeJob, (typeof CONTENT_FIELDS)[number]> {
  const out: Pick<NodeJob, (typeof CONTENT_FIELDS)[number]> = {};
  for (const f of CONTENT_FIELDS) if (from[f] != null) Object.assign(out, { [f]: from[f] });
  return out;
}

// --- Merge ---

/** The refusals of merging `boxId` into `stackId` that don't depend on the job's name. */
export function mergeRefusal(
  canvas: Canvas,
  boxId: string,
  stackId: string,
  registry: Resolver,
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
  if (!implementsType(stack, type, registry)) return { code: 'JOB_NOT_IMPLEMENTED', nodeId: stackId, type };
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
  registry: Resolver,
): { taken: string[]; replaces?: string; dropped: number } {
  const box = nodeIn(canvas, boxId);
  const stack = nodeIn(canvas, stackId);
  const replaced =
    box && stack && hasNodeType(box) ? replacedJob(canvas, box.type, stack, registry, between(boxId, stackId)) : undefined;
  return {
    taken: (stack ? jobList(stack) : []).filter((j) => j !== replaced).map((j) => j.name),
    ...(replaced ? { replaces: replaced.name } : {}),
    dropped: (canvas.edges ?? []).filter(between(boxId, stackId)).length,
  };
}

/**
 * Merges box `boxId` into stack `stackId` as job `name`, as one edit: the box
 * becomes the job, its arrows move to the stack with `job: name`, and the box
 * goes, with its id in every zone's lists. Box↔stack arrows go too. `patchFile`
 * says `canvas` is a patch file edited without its base, as for `removeNode`.
 */
function applyMerge(
  canvas: Canvas,
  edit: Extract<JobEdit, { kind: 'merge' }>,
  registry: Resolver,
  opts: { patchFile?: boolean },
): EngineResult {
  const { boxId, stackId, name } = edit;
  const refused = mergeRefusal(canvas, boxId, stackId, registry);
  if (refused) return { ok: false, error: refused };
  const box = nodeIn(canvas, boxId) as InlineNode;
  const stack = nodeIn(canvas, stackId) as InlineNode;

  const dropped = between(boxId, stackId);
  const replaced = replacedJob(canvas, box.type, stack, registry, dropped);
  const kept = jobList(stack).filter((j) => j !== replaced);
  const badName = nameRefusal(stackId, name, kept);
  if (badName) return { ok: false, error: badName };

  const job: NodeJob = { type: box.type, name, ...contentOf(box) };
  const pinned = pinOnLanding(stack, kept, registry);
  const rewrite = (end: EdgeEndpoint) => (end.node === boxId ? { ...end, node: stackId, job: name } : pinned(end));
  const edges = rekeyedEdges(canvas.edges ?? [], rewrite, dropped);

  return edited(canvas, (draft) => {
    writeJobs(draftNode(draft, stackId), placeJob(stack, replaced, job));
    dropNodeEntry(draft, boxId, opts.patchFile);
    writeEdges(draft, canvas, edges);
  });
}

// --- Move ---

/** The refusals of moving job `job` of `fromId` to `toId` that don't depend on its new name. */
function moveRefusal(
  canvas: Canvas,
  fromId: string,
  job: string,
  toId: string,
  registry: Resolver,
): EngineError | undefined {
  const from = nodeIn(canvas, fromId);
  if (!from) return { code: 'NODE_NOT_FOUND', nodeId: fromId };
  const moved = findJob(from, job);
  if (!moved) return { code: 'JOB_NOT_FOUND', nodeId: fromId, job };
  const to = nodeIn(canvas, toId);
  if (!to) return { code: 'NODE_NOT_FOUND', nodeId: toId };
  if (fromId === toId) return { code: 'JOB_MERGE_REFUSED', nodeId: fromId, reason: 'same-node' };
  const type = typeKeyOf(moved.type);
  if (!implementsType(to, type, registry)) return { code: 'JOB_NOT_IMPLEMENTED', nodeId: toId, type };
  return undefined;
}

/** The edges a move of job `job` of `from` to `toId` drops: those between the job and `toId`. */
const betweenJobAnd = (from: Node, job: string, toId: string, registry: Resolver) => (e: Edge) =>
  (reachesJob(from, e.from, job, registry) && e.to.node === toId) ||
  (reachesJob(from, e.to, job, registry) && e.from.node === toId);

/**
 * What a move of job `job` of `fromId` to `toId` would do, for drop targets and
 * the dialog that asks for the job's name: the refusal that doesn't depend on
 * the name, if any; otherwise the target's job names once its unused default job
 * is replaced (`taken`), that job's name (`replaces`), and how many arrows between
 * the job and the target go (`dropped`). A refused move gives the target's job
 * names as they are, and drops nothing.
 */
export function movePreview(
  canvas: Canvas,
  fromId: string,
  job: string,
  toId: string,
  registry: Resolver,
): { taken: string[]; replaces?: string; refusal?: EngineError; dropped: number } {
  const to = nodeIn(canvas, toId);
  const names = (jobs: NodeJob[]) => jobs.map((j) => j.name);
  const refusal = moveRefusal(canvas, fromId, job, toId, registry);
  if (refusal) return { taken: to ? names(jobList(to)) : [], refusal, dropped: 0 };

  const from = nodeIn(canvas, fromId)!;
  const moved = findJob(from, job)!;
  const dropped = betweenJobAnd(from, job, toId, registry);
  const replaced = replacedJob(canvas, moved.type, to!, registry, dropped);
  return {
    taken: names(jobList(to!).filter((j) => j !== replaced)),
    ...(replaced ? { replaces: replaced.name } : {}),
    dropped: (canvas.edges ?? []).filter(dropped).length,
  };
}

/**
 * Moves job `job` of `fromId` to `toId` as job `name`. Each end that reached the
 * job moves to `toId` and names `name`, keeping its port; arrows between the job
 * and `toId` go. The target gains the job as a merge's stack does. `fromId` may
 * be left with no jobs.
 */
function applyMove(canvas: Canvas, edit: Extract<JobEdit, { kind: 'move' }>, registry: Resolver): EngineResult {
  const { fromId, job, toId, name } = edit;
  const refused = moveRefusal(canvas, fromId, job, toId, registry);
  if (refused) return { ok: false, error: refused };
  const from = nodeIn(canvas, fromId) as InlineNode;
  const to = nodeIn(canvas, toId) as InlineNode;
  const moved = findJob(from, job)!;

  const dropped = betweenJobAnd(from, job, toId, registry);
  const replaced = replacedJob(canvas, moved.type, to, registry, dropped);
  const kept = jobList(to).filter((j) => j !== replaced);
  const badName = nameRefusal(toId, name, kept);
  if (badName) return { ok: false, error: badName };

  const pinned = pinOnLanding(to, kept, registry);
  const rewrite = (end: EdgeEndpoint) =>
    reachesJob(from, end, job, registry) ? { ...end, node: toId, job: name } : pinned(end);
  const edges = rekeyedEdges(canvas.edges ?? [], rewrite, dropped);

  return edited(canvas, (draft) => {
    writeJobs(draftNode(draft, fromId), jobList(from).filter((j) => j !== moved));
    writeJobs(draftNode(draft, toId), placeJob(to, replaced, { ...moved, name }));
    writeEdges(draft, canvas, edges);
  });
}

// --- Split ---

/**
 * Splits job `job` of `nodeId` off into a new box `newId`: `{ id, type, …the
 * job's content fields, position }`. Each end that reached the job moves to the
 * box and drops `job`, keeping its port. A release names its destination zone or null for
 * open canvas. Without a destination a split keeps the source membership. In a patch file it's `add: true`.
 */
function applySplit(
  canvas: Canvas,
  edit: Extract<JobEdit, { kind: 'split' }>,
  registry: Resolver,
  opts: { patchFile?: boolean },
): EngineResult {
  const { nodeId, job, newId, position, zoneId } = edit;
  if (zoneId != null && !opts.patchFile && !nodeIn(canvas, zoneId)) {
    return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: zoneId } };
  }
  const node = nodeIn(canvas, nodeId);
  if (!node) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
  const split = findJob(node, job);
  if (!split) return { ok: false, error: { code: 'JOB_NOT_FOUND', nodeId, job } };
  if (nodeIn(canvas, newId)) return { ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: newId } };

  const box: InlineNode = {
    id: newId,
    type: split.type,
    ...contentOf(split),
    ...(position ? { position } : {}),
    ...(opts.patchFile ? { add: true } : {}),
  };
  const rewrite = (end: EdgeEndpoint): EdgeEndpoint => {
    if (!reachesJob(node, end, job, registry)) return end;
    const { job: _job, ...rest } = end;
    return { ...rest, node: newId };
  };
  const edges = rekeyedEdges(canvas.edges ?? [], rewrite);

  return edited(canvas, (draft) => {
    writeJobs(draftNode(draft, nodeId), jobList(node).filter((j) => j !== split));
    if (zoneId === undefined) {
      for (const n of draft.nodes ?? []) {
        const members = listEntries((n as { contains?: Appendable<string> }).contains);
        if (members.includes(nodeId) && !members.includes(newId)) members.push(newId);
      }
    } else if (zoneId !== null) {
      const zone = draftNode(draft, zoneId);
      if (!zone) {
        // Only a patch can land in a zone declared outside the edited file.
        draft.nodes!.push({ id: zoneId, contains: { append: [newId] } } as unknown as Node);
      } else if (zone.contains == null) {
        Object.assign(zone, { contains: opts.patchFile && !zone.add ? { append: [newId] } : [newId] });
      } else {
        const members = listEntries(zone.contains as Appendable<string>);
        if (!members.includes(newId)) members.push(newId);
      }
    }
    draft.nodes!.push(box);
    writeEdges(draft, canvas, edges);
  });
}

// --- Rename ---

/** Renames job `job` of `nodeId` to `name`, and every edge end on the node that names it. */
function applyRename(canvas: Canvas, edit: Extract<JobEdit, { kind: 'rename' }>): EngineResult {
  const { nodeId, job, name } = edit;
  const node = nodeIn(canvas, nodeId);
  if (!node) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
  const renamed = findJob(node, job);
  if (!renamed) return { ok: false, error: { code: 'JOB_NOT_FOUND', nodeId, job } };
  const badName = nameRefusal(nodeId, name, jobList(node).filter((j) => j !== renamed));
  if (badName) return { ok: false, error: badName };
  if (name === job) return edited(canvas, () => {});

  const rewrite = (end: EdgeEndpoint) => (end.node === nodeId && end.job === job ? { ...end, job: name } : end);
  const edges = rekeyedEdges(canvas.edges ?? [], rewrite);

  return edited(canvas, (draft) => {
    writeJobs(draftNode(draft, nodeId), jobList(node).map((j) => (j === renamed ? { ...j, name } : j)));
    writeEdges(draft, canvas, edges);
  });
}

/**
 * Applies a job edit as one undo step. `patchFile` says `canvas` is a patch file
 * edited without its base (see `removeNode`); `patchJobEdit` checks that every
 * node the edit names is one the project added.
 */
export function applyJobEdit(
  canvas: Canvas,
  edit: JobEdit,
  registry: Resolver,
  opts: { patchFile?: boolean } = {},
): EngineResult {
  switch (edit.kind) {
    case 'merge':
      return applyMerge(canvas, edit, registry, opts);
    case 'move':
      return applyMove(canvas, edit, registry);
    case 'split':
      return applySplit(canvas, edit, registry, opts);
    case 'rename':
      return applyRename(canvas, edit);
  }
}

// --- Names ---

/** `base`, else the first of `base-2`, `base-3`, … that isn't in `taken`. */
function unused(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/**
 * A job name from a node id: lowercase, each run of other characters made `-`,
 * `job-` in front when it doesn't start with a letter, then `-2`, `-3`, … until
 * it's not in `taken`.
 */
export function proposeJobName(id: string, taken: readonly string[]): string {
  const slug = id.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return unused(slug === '' ? 'job' : /^[a-z]/.test(slug) ? slug : `job-${slug}`, taken);
}

/** A node id for a job split off into its own box: its name, then `-2`, `-3`, … until it's not in `takenIds`. */
export function proposeNodeId(name: string, takenIds: readonly string[]): string {
  return unused(name, takenIds);
}
