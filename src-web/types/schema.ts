import { z } from 'zod/v4';
import type { KnownKeys } from './knownKeys';

// --- Primitives ---

export const PropertyValue = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);
export type PropertyValue = z.infer<typeof PropertyValue>;

export const PropertyMap = z.record(z.string(), PropertyValue);
export type PropertyMap = z.infer<typeof PropertyMap>;

// --- Annotations ---

export const Note = z.looseObject({
  id: z.string().optional(),
  author: z.string(),
  content: z.string(),
  tags: z.array(z.string()).optional(),
  createdAt: z.string().optional(),
});
export type Note = KnownKeys<z.infer<typeof Note>>;

// --- Spatial ---

export const Position = z.looseObject({
  x: z.number(),
  y: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  autoSize: z.boolean().optional(),
});
export type Position = KnownKeys<z.infer<typeof Position>>;

// --- Enforcement ---

export const EnforcedBy = z.looseObject({
  kind: z.string(),
  description: z.string().optional(),
  /** Repo-relative path or http(s) URL. Documentation only. */
  decision: z.string().optional(),
  /** Address of an enforcing logical node. */
  node: z.string().optional(),
});
export type EnforcedBy = KnownKeys<z.infer<typeof EnforcedBy>>;

/** Fields shared by inline and ref nodes: patch removal and zone semantics. */
const zoneFields = {
  remove: z.boolean().optional(),
  /** Patch files only: states that the entry adds something the base lacks. */
  add: z.boolean().optional(),
  contains: z.array(z.string()).optional(),
  trust: z.string().optional(),
  acceptsFrom: z.array(z.string()).optional(),
  enforcedBy: z.array(EnforcedBy).optional(),
  /** Why the node has its trust level. Documentation only, never enforcement. */
  decision: z.string().optional(),
};

// --- Data Pillar ---

export const Entity = z.looseObject({
  name: z.string(),
  description: z.string().optional(),
  codeRefs: z.array(z.string()).optional(),
  remove: z.boolean().optional(),
  /** Patch files only: states that the entry adds something the base lacks. */
  add: z.boolean().optional(),
});
export type Entity = KnownKeys<z.infer<typeof Entity>>;

// --- Connections Pillar ---

export const EdgeEndpoint = z.looseObject({
  node: z.string(),
  /**
   * The job on the node this end reaches. Absent, the end reaches the node itself
   * when the node has no jobs or the end is on one of the node type's own ports,
   * else the node's job when it has one; on a node with two or more jobs it must be set.
   */
  job: z.string().optional(),
  port: z.string().optional(),
});
export type EdgeEndpoint = KnownKeys<z.infer<typeof EdgeEndpoint>>;

export const Edge = z.looseObject({
  from: EdgeEndpoint,
  to: EdgeEndpoint,
  protocol: z.string().optional(),
  label: z.string().optional(),
  entities: z.array(z.string()).optional(),
  notes: z.array(Note).optional(),
  remove: z.boolean().optional(),
  /** Patch files only: states that the entry adds something the base lacks. */
  add: z.boolean().optional(),
  enforcedBy: z.array(EnforcedBy).optional(),
  /** The reply leg of a request going the other way (a webhook): the cycle check skips it. */
  callback: z.boolean().optional(),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type Edge = Omit<KnownKeys<z.infer<typeof Edge>>, 'from' | 'to' | 'notes' | 'enforcedBy'> & {
  from: EdgeEndpoint;
  to: EdgeEndpoint;
  notes?: Note[];
  enforcedBy?: EnforcedBy[];
};

// --- Type References ---

/**
 * Matches type references: 'namespace/name' or 'namespace/name@[~^]major.minor.patch'
 * Namespace and name: lowercase alphanumeric + hyphens, starting with a letter.
 */
const TYPE_REF_RE = /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*(@[~^]?\d+\.\d+\.\d+)?$/;

export const TypeRefString = z.string().regex(
  TYPE_REF_RE,
  'Type reference must be namespace/name or namespace/name@version (e.g., data/database@^1.0.0)',
);

// --- Cross-project links ---

export const NodeLink = z.looseObject({
  project: z.string(),
  node: z.string(),
});
export type NodeLink = KnownKeys<z.infer<typeof NodeLink>>;

/**
 * A `projects:` entry. `git`, `rev` and `path` take any value here and are checked when the
 * project is opened (`parsePin`), so a bad entry costs only that project, not the declaring one.
 */
export const ProjectLink = z.looseObject({
  git: z.unknown().optional(),
  rev: z.unknown().optional(),
  path: z.unknown().optional(),
  description: z.string().optional(),
});
export type ProjectLink = KnownKeys<z.infer<typeof ProjectLink>>;

// --- Software Pillar ---

export const JOB_NAME_RE = /^[a-z][a-z0-9-]*$/;

/** One job a node does: a generic job type, named uniquely within the node. */
export const NodeJob = z.looseObject({
  type: TypeRefString,
  name: z.string().regex(JOB_NAME_RE, 'Job name must be lowercase letters, digits and hyphens, starting with a letter'),
  displayName: z.string().optional(),
  description: z.string().optional(),
  args: PropertyMap.optional(),
  notes: z.array(Note).optional(),
  codeRefs: z.array(z.string()).optional(),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type NodeJob = Omit<KnownKeys<z.infer<typeof NodeJob>>, 'notes'> & { notes?: Note[] };

export const InlineNode = z.looseObject({
  id: z.string(),
  type: TypeRefString,
  displayName: z.string().optional(),
  description: z.string().optional(),
  args: PropertyMap.optional(),
  position: Position.optional(),
  codeRefs: z.array(z.string()).optional(),
  notes: z.array(Note).optional(),
  link: NodeLink.optional(),
  /** The jobs this node does; only a stack type's nodes list them. */
  jobs: z.array(NodeJob).optional(),
  /** Per-instance color override (hex string, e.g. "#ff6b6b") */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Must be a 6-digit hex color (e.g. "#ff6b6b")').optional(),
  ...zoneFields,
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type InlineNode = Omit<KnownKeys<z.infer<typeof InlineNode>>, 'position' | 'notes' | 'link' | 'jobs' | 'enforcedBy'> & {
  position?: Position;
  notes?: Note[];
  link?: NodeLink;
  jobs?: NodeJob[];
  enforcedBy?: EnforcedBy[];
};

export const RefNode = z.looseObject({
  id: z.string(),
  ref: z.string(),
  position: Position.optional(),
  codeRefs: z.array(z.string()).optional(),
  notes: z.array(Note).optional(),
  ...zoneFields,
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type RefNode = Omit<KnownKeys<z.infer<typeof RefNode>>, 'position' | 'notes' | 'enforcedBy'> & {
  position?: Position;
  notes?: Note[];
  enforcedBy?: EnforcedBy[];
};

export const Node = z.union([RefNode, InlineNode]);
export type Node = RefNode | InlineNode;

/** A zone is a place, not something placed: any node with `contains` or `trust` (a patch's `null` deletes them). */
export const isZoneNode = (n: Node) => n.contains != null || n.trust != null;

/**
 * An inline node whose type can be analysed. A patch entry that only enriches a
 * base node has no type of its own, so the `Node` type overstates what it holds.
 */
export const hasNodeType = (n: Node): n is InlineNode =>
  !('ref' in n) && typeof (n as { type?: unknown }).type === 'string';

// --- Patch files: `{ append }` on unordered list fields ---

/** A list field as a patch file may write it: a whole list (replaces) or `{ append: [...] }` (adds to the base's). */
export type Appendable<T> = T[] | { append: T[] };

/** The list schema a patch file uses for `item`: a plain list, or exactly `{ append: [items] }`. */
const appendable = <T extends z.ZodType>(item: T) =>
  z.union([z.array(item), z.strictObject({ append: z.array(item) })]);

export const isAppend = (v: unknown): v is { append: unknown[] } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Array.isArray((v as { append?: unknown }).append);

/** The entries a list field holds as written, in either form; none for a field a patch deletes with `null`. */
export function listEntries<T>(v: Appendable<T> | null | undefined): T[] {
  if (v === undefined || v === null) return [];
  return isAppend(v) ? v.append : v;
}

/** `next` written back in the form `original` used, so an edit never turns an append into a replace. */
export function withEntries<T>(original: Appendable<T> | null | undefined, next: T[]): Appendable<T> {
  return isAppend(original) ? { append: next } : next;
}

// --- Patch files: `null` deletes a field ---

/** `T` as a patch file may write it: each field `T` may leave out may also be `null`, which deletes it. */
type Deletable<T> = { [K in keyof T]: undefined extends T[K] ? T[K] | null : T[K] };

type DeletableShape<S extends z.core.$ZodShape> = {
  [K in keyof S]: S[K] extends z.ZodOptional<infer I> ? z.ZodOptional<z.ZodNullable<I>> : S[K];
};

/**
 * `shape` for a patch file: each optional field also takes `null`, which deletes
 * the field from the base (RFC 7386). A whole object such as `args` can be deleted,
 * a key inside it cannot. Required fields, which identify the entry, stay non-null.
 */
function deletable<S extends z.core.$ZodShape>(shape: S): DeletableShape<S> {
  return Object.fromEntries(
    Object.entries(shape).map(([k, v]) => [k, v instanceof z.ZodOptional ? z.optional(z.nullable(v.unwrap())) : v]),
  ) as DeletableShape<S>;
}

/** List fields shared by inline and ref patch entries. */
const patchNodeLists = deletable({
  codeRefs: appendable(z.string()).optional(),
  notes: appendable(Note).optional(),
  contains: appendable(z.string()).optional(),
  acceptsFrom: appendable(z.string()).optional(),
  enforcedBy: appendable(EnforcedBy).optional(),
});
type PatchNodeLists = {
  codeRefs?: Appendable<string>;
  notes?: Appendable<Note>;
  contains?: Appendable<string>;
  acceptsFrom?: Appendable<string>;
  enforcedBy?: Appendable<EnforcedBy>;
};
type NodeListKey = keyof PatchNodeLists;

/** A node entry in a patch file: like InlineNode, but `type` is optional (enrich or remove). */
export const PatchNode = z.looseObject({
  ...deletable(InlineNode.shape),
  type: TypeRefString.optional(),
  ...patchNodeLists,
  // Not in patchNodeLists: ref entries have no jobs.
  ...deletable({ jobs: appendable(NodeJob).optional() }),
});
export type PatchNode = Deletable<
  Omit<InlineNode, 'type' | 'jobs' | NodeListKey> & PatchNodeLists & { jobs?: Appendable<NodeJob> }
> & { type?: string };

export const PatchRefNode = z.looseObject({ ...deletable(RefNode.shape), ...patchNodeLists });
export type PatchRefNode = Deletable<Omit<RefNode, NodeListKey> & PatchNodeLists>;

export const PatchEdge = z.looseObject({
  ...deletable(Edge.shape),
  ...deletable({
    notes: appendable(Note).optional(),
    entities: appendable(z.string()).optional(),
    enforcedBy: appendable(EnforcedBy).optional(),
  }),
});
export type PatchEdge = Deletable<
  Omit<Edge, 'notes' | 'entities' | 'enforcedBy'> & {
    notes?: Appendable<Note>;
    entities?: Appendable<string>;
    enforcedBy?: Appendable<EnforcedBy>;
  }
>;

export const PatchEntity = z.looseObject({
  ...deletable(Entity.shape),
  ...deletable({ codeRefs: appendable(z.string()).optional() }),
});
export type PatchEntity = Deletable<Omit<Entity, 'codeRefs'> & { codeRefs?: Appendable<string> }>;

// --- Project ---

export const ProjectMetadata = z.looseObject({
  name: z.string(),
  description: z.string().optional(),
  version: z.string().optional(),
});
export type ProjectMetadata = KnownKeys<z.infer<typeof ProjectMetadata>>;

// --- Canvas File ---

export const Canvas = z.looseObject({
  apiVersion: z.string().optional(),
  id: z.string().optional(),
  type: TypeRefString.optional(),
  displayName: z.string().optional(),
  description: z.string().optional(),
  args: PropertyMap.optional(),
  codeRefs: z.array(z.string()).optional(),
  notes: z.array(Note).optional(),
  project: ProjectMetadata.optional(),
  projects: z.record(z.string(), ProjectLink).optional(),
  nodes: z.array(Node).optional(),
  entities: z.array(Entity).optional(),
  edges: z.array(Edge).optional(),
  extends: z.string().optional(),
  trustLevels: z.array(z.string()).optional(),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type Canvas = Omit<KnownKeys<z.infer<typeof Canvas>>, 'notes' | 'project' | 'projects' | 'nodes' | 'entities' | 'edges'> & {
  notes?: Note[];
  project?: ProjectMetadata;
  projects?: Record<string, ProjectLink>;
  nodes?: Node[];
  entities?: Entity[];
  edges?: Edge[];
};

/**
 * Canvas as written in an extending project's patch files: nodes may omit `type`,
 * unordered list fields may be `{ append: [...] }`, and `null` deletes a field.
 * PatchRefNode first so `ref` entries stay refs. `trustLevels` is ordered, so it
 * stays a plain list. The entry lists and `extends` are not merged, so they never
 * take `null`.
 */
export const PatchCanvas = z.looseObject({
  ...deletable(Canvas.shape),
  ...deletable({
    codeRefs: appendable(z.string()).optional(),
    notes: appendable(Note).optional(),
  }),
  nodes: z.array(z.union([PatchRefNode, PatchNode])).optional(),
  edges: z.array(PatchEdge).optional(),
  entities: z.array(PatchEntity).optional(),
  extends: z.string().optional(),
});
export type PatchCanvas = Deletable<
  Omit<Canvas, 'codeRefs' | 'notes' | 'nodes' | 'edges' | 'entities' | 'extends'> & {
    codeRefs?: Appendable<string>;
    notes?: Appendable<Note>;
  }
> & {
  nodes?: (PatchRefNode | PatchNode)[];
  edges?: PatchEdge[];
  entities?: PatchEntity[];
  extends?: string;
};

// --- Refinements ---

export const RootCanvas = Canvas.refine(
  (f) => f.project != null,
  { message: 'Root canvas must have project metadata' },
);

export const SubsystemCanvas = Canvas.refine(
  (f) => f.type != null,
  { message: 'Subsystem canvas must have type' },
);
