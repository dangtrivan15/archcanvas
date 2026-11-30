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

// --- Data Pillar ---

export const Entity = z.looseObject({
  name: z.string(),
  description: z.string().optional(),
  codeRefs: z.array(z.string()).optional(),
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
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type Edge = Omit<KnownKeys<z.infer<typeof Edge>>, 'from' | 'to' | 'notes'> & {
  from: EdgeEndpoint;
  to: EdgeEndpoint;
  notes?: Note[];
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
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type InlineNode = Omit<KnownKeys<z.infer<typeof InlineNode>>, 'position' | 'notes' | 'link'> & {
  position?: Position;
  notes?: Note[];
  link?: NodeLink;
};

export const RefNode = z.looseObject({
  id: z.string(),
  ref: z.string(),
  position: Position.optional(),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type RefNode = Omit<KnownKeys<z.infer<typeof RefNode>>, 'position'> & {
  position?: Position;
};

export const Node = z.union([RefNode, InlineNode]);
export type Node = RefNode | InlineNode;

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

// --- Refinements ---

export const RootCanvas = Canvas.refine(
  (f) => f.project != null,
  { message: 'Root canvas must have project metadata' },
);

export const SubsystemCanvas = Canvas.refine(
  (f) => f.type != null,
  { message: 'Subsystem canvas must have type' },
);
