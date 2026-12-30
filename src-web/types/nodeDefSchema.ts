import { z } from 'zod/v4';
import { PropertyMap } from './schema';
import type { KnownKeys } from './knownKeys';

// --- Enums ---

export const ArgType = z.enum(['string', 'number', 'boolean', 'enum', 'duration']);
export type ArgType = z.infer<typeof ArgType>;

export const PortDirection = z.enum(['inbound', 'outbound']);
export type PortDirection = z.infer<typeof PortDirection>;

export const BuiltinShapeName = z.enum([
  'rectangle',
  'cylinder',
  'pipe',
  'hexagon',
  'parallelogram',
  'cloud',
  'stadium',
  'document',
  'badge',
  'container',
  'diamond',
  'trapezoid',
  'octagon',
  'pentagon',
  'arrow-right',
  'rounded-rect',
]);
export type BuiltinShapeName = z.infer<typeof BuiltinShapeName>;

/**
 * Regex for valid CSS clip-path function values.
 * Accepts polygon(), circle(), ellipse(), inset(), and path().
 * Rejects url() references — they are stripped during SVG export and would
 * silently break, so we fail early at the schema level.
 */
const CLIP_PATH_RE = /^(polygon|circle|ellipse|inset|path)\s*\(/;

export const CustomShape = z.looseObject({
  clipPath: z.string().refine(
    (v) => CLIP_PATH_RE.test(v.trim()),
    {
      message:
        'clipPath must start with a valid CSS function (polygon, circle, ellipse, inset, or path). ' +
        'url() references are not supported — they are stripped during SVG export.',
    },
  ),
});
export type CustomShape = KnownKeys<z.infer<typeof CustomShape>>;

export const Shape = z.union([BuiltinShapeName, CustomShape]);
export type Shape = BuiltinShapeName | CustomShape;

// --- Spec Components ---

export const ArgDef = z.looseObject({
  name: z.string(),
  type: ArgType,
  required: z.boolean().optional(),
  options: z.array(z.string()).optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  description: z.string().optional(),
});
export type ArgDef = KnownKeys<z.infer<typeof ArgDef>>;

export const PortDef = z.looseObject({
  name: z.string(),
  direction: PortDirection,
  protocol: z.array(z.string()),
  description: z.string().optional(),
});
export type PortDef = KnownKeys<z.infer<typeof PortDef>>;

export const ChildConstraint = z.looseObject({
  nodedef: z.string(),
  min: z.number().optional(),
  max: z.number().optional(),
});
export type ChildConstraint = KnownKeys<z.infer<typeof ChildConstraint>>;

export const AiHints = z.looseObject({
  context: z.string().optional(),
  reviewHints: z.array(z.string()).optional(),
});
export type AiHints = KnownKeys<z.infer<typeof AiHints>>;

export const Variant = z.looseObject({
  name: z.string(),
  description: z.string().optional(),
  args: PropertyMap,
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type Variant = KnownKeys<z.infer<typeof Variant>>;

// --- Top-level ---

export const NodeDefMetadata = z.looseObject({
  name: z.string(),
  namespace: z.string(),
  version: z.string(),
  displayName: z.string(),
  description: z.string(),
  icon: z.string(),
  tags: z.array(z.string()).optional(),
  shape: Shape,
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type NodeDefMetadata = Omit<KnownKeys<z.infer<typeof NodeDefMetadata>>, 'shape'> & {
  shape: Shape;
};

export const NodeDefSpec = z.looseObject({
  /** Job types a stack type's nodes may do, as unversioned namespace/name; the first is the default job. */
  implements: z
    .array(z.string().regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/, 'implements entries are namespace/name, without a version'))
    .optional(),
  args: z.array(ArgDef).optional(),
  ports: z.array(PortDef).optional(),
  children: z.array(ChildConstraint).optional(),
  ai: AiHints.optional(),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type NodeDefSpec = Omit<KnownKeys<z.infer<typeof NodeDefSpec>>, 'args' | 'ports' | 'children' | 'ai'> & {
  implements?: string[];
  args?: ArgDef[];
  ports?: PortDef[];
  children?: ChildConstraint[];
  ai?: AiHints;
};

export const NodeDef = z.looseObject({
  kind: z.literal('NodeDef'),
  apiVersion: z.literal('v1'),
  metadata: NodeDefMetadata,
  spec: NodeDefSpec,
  variants: z.array(Variant).optional(),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type NodeDef = Omit<KnownKeys<z.infer<typeof NodeDef>>, 'metadata' | 'spec' | 'variants'> & {
  metadata: NodeDefMetadata;
  spec: NodeDefSpec;
  variants?: Variant[];
};
