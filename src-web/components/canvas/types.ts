import type { Node } from '@/types';
import type { NodeDef, PortDef } from '@/types/nodeDefSchema';
import type { JobGroupData } from './jobHandles';
import type { Edge } from '@/types';
import type { DiffStatus } from '@/core/diff/types';

/** A key argument with a non-default value, displayed on the node face. */
export interface KeyArg {
  name: string;
  value: string | number | boolean | string[];
}

/** Metadata badge flags derived from existing node data. */
export interface NodeBadges {
  hasNotes: boolean;
  hasCodeRefs: boolean;
  childCount: number;
}

/** Text-based child summary grouped by namespace (for RefNodes only). */
export type ChildSummary = string | undefined;

export interface FrameNodeData {
  /** The zone sets `trust` itself: drawn with the heavy line. */
  setsTrust: boolean;
  /** Its own trust level, when setsTrust. */
  trust?: string;
  /** Frame rectangle width in canvas units. */
  width: number;
  /** Frame rectangle height in canvas units. */
  height: number;
  /** The zone belongs to a base the user can't edit: the label shows not-allowed. */
  locked?: boolean;
  /** A removed zone, drawn as an inert frame where its members were (the diff's ghost). */
  ghost?: boolean;
}

export interface CanvasNodeData extends Record<string, unknown> {
  node: Node;
  nodeDef: NodeDef | undefined;
  isRef: boolean;
  /** Diff overlay status — undefined when diff is inactive */
  diffStatus?: DiffStatus;
  /** First 2 args with non-default values (inline nodes only) */
  keyArgs?: KeyArg[];
  /** Metadata badge flags */
  badges?: NodeBadges;
  /** Namespace-grouped child summary string (RefNodes only) */
  childSummary?: ChildSummary;
  /** One group per job, set only with two or more jobs. */
  jobGroups?: JobGroupData[];
  /** The one job's type ports, drawn as the node's own, set only with exactly one job. */
  jobPorts?: PortDef[];
  /** Set on 'archZoneFrame' nodes only: what the frame draws and its size. */
  frame?: FrameNodeData;
}

export interface CanvasEdgeData extends Record<string, unknown> {
  edge: Edge;
  styleCategory: 'sync' | 'async' | 'default';
  inherited?: boolean;
  isSelected?: boolean;
  /** Diff overlay status — undefined when diff is inactive */
  diffStatus?: DiffStatus;
}

export const PROTOCOL_STYLES: Record<string, 'sync' | 'async'> = {
  HTTP: 'sync', HTTPS: 'sync', gRPC: 'sync', SQL: 'sync',
  Kafka: 'async', SQS: 'async', RabbitMQ: 'async', NATS: 'async',
};
