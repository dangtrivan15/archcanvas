import { z } from 'zod';
import type { KnownKeys } from './knownKeys';
import { TypeRefString, EnforcedBy } from './schema';

export const SUPPORTED_DEPLOYMENT_VERSIONS: readonly string[] = ['v1'];

// --- Enforcement ---

// Defined in schema.ts; re-exported so existing importers keep working.
export { EnforcedBy } from './schema';

// --- Zones ---

export interface Zone {
  id: string;
  type?: string;
  displayName?: string;
  description?: string;
  trust?: string;
  /** Why the zone has its trust level. Documentation only, never enforcement. */
  decision?: string;
  /** Zone ids that may reach this zone; everything else is denied. */
  acceptsFrom?: string[];
  enforcedBy?: EnforcedBy[];
  place?: string[];
  zones?: Zone[];
}

// Recursive: Zod v4 getter form. The TS type is written by hand because
// KnownKeys only strips the top level and the schema is self-referential.
export const Zone: z.ZodType<Zone> = z.looseObject({
  id: z.string(),
  type: TypeRefString.optional(),
  displayName: z.string().optional(),
  description: z.string().optional(),
  trust: z.string().optional(),
  decision: z.string().optional(),
  acceptsFrom: z.array(z.string()).optional(),
  enforcedBy: z.array(EnforcedBy).optional(),
  place: z.array(z.string()).optional(),
  get zones(): z.ZodOptional<z.ZodArray<z.ZodType<Zone>>> {
    return z.array(Zone).optional();
  },
}) as unknown as z.ZodType<Zone>;

// --- Crossings ---

const CrossingEdge = z.looseObject({
  from: z.string(),
  to: z.string(),
  fromPort: z.string().optional(),
  toPort: z.string().optional(),
});
type CrossingEdge = KnownKeys<z.infer<typeof CrossingEdge>>;

export const CrossingNote = z.looseObject({
  edge: CrossingEdge,
  enforcedBy: z.array(EnforcedBy),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type CrossingNote = Omit<KnownKeys<z.infer<typeof CrossingNote>>, 'edge' | 'enforcedBy'> & {
  edge: CrossingEdge;
  enforcedBy: EnforcedBy[];
};

// --- Deployment file ---

export const Deployment = z.looseObject({
  kind: z.literal('Deployment'),
  apiVersion: z.string(),
  description: z.string().optional(),
  trustLevels: z.array(z.string()).optional(),
  default: z.string().optional(),
  zones: z.array(Zone).default([]),
  crossings: z.array(CrossingNote).optional(),
});
// KnownKeys only strips the top level, so nested object fields are re-typed explicitly.
export type Deployment = Omit<KnownKeys<z.infer<typeof Deployment>>, 'zones' | 'crossings'> & {
  zones: Zone[];
  crossings?: CrossingNote[];
};
