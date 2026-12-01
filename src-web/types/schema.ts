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

export const ProjectLink = z.looseObject({
  path: z.string(),
  description: z.string().optional(),
});
export type ProjectLink = KnownKeys<z.infer<typeof ProjectLink>>;

// --- Software Pillar ---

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
  /** Per-instance color override (hex string, e.g. "#ff6b6b") */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Must be a 6-digit hex color (e.g. "#ff6b6b")').optional(),
  ...zoneFields,
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type InlineNode = Omit<KnownKeys<z.infer<typeof InlineNode>>, 'position' | 'notes' | 'link' | 'enforcedBy'> & {
  position?: Position;
  notes?: Note[];
  link?: NodeLink;
  enforcedBy?: EnforcedBy[];
};

export const RefNode = z.looseObject({
  id: z.string(),
  ref: z.string(),
  position: Position.optional(),
  ...zoneFields,
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type RefNode = Omit<KnownKeys<z.infer<typeof RefNode>>, 'position' | 'enforcedBy'> & {
  position?: Position;
  enforcedBy?: EnforcedBy[];
};

export const Node = z.union([RefNode, InlineNode]);
export type Node = RefNode | InlineNode;

/** A zone is a place, not something placed: any node with `contains` or `trust`. */
export const isZoneNode = (n: Node) => n.contains !== undefined || n.trust !== undefined;

/**
 * An inline node whose type can be analysed. A patch entry that only enriches a
 * base node has no type of its own, so the `Node` type overstates what it holds.
 */
export const hasNodeType = (n: Node): n is InlineNode =>
  !('ref' in n) && typeof (n as { type?: unknown }).type === 'string';

/** A node entry in a patch file: like InlineNode, but `type` is optional (enrich or remove). */
export const PatchNode = InlineNode.extend({ type: TypeRefString.optional() });
export type PatchNode = Omit<InlineNode, 'type'> & { type?: string };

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
  default: z.string().optional(),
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

/** Canvas as written in an extending project's patch files: nodes may omit `type`. RefNode first so `ref` entries stay refs. */
export const PatchCanvas = Canvas.extend({
  nodes: z.array(z.union([RefNode, PatchNode])).optional(),
});
export type PatchCanvas = Omit<Canvas, 'nodes'> & {
  nodes?: (RefNode | PatchNode)[];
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
