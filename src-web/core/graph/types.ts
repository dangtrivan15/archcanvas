import type { Patch } from 'immer';
import type { Canvas } from '@/types';

// --- Error Codes (hard — block the operation) ---

export type EngineError =
  | { code: 'DUPLICATE_NODE_ID'; nodeId: string }
  | { code: 'NODE_NOT_FOUND'; nodeId: string }
  | { code: 'EDGE_ENDPOINT_NOT_FOUND'; endpoint: string; side: 'from' | 'to' }
  | { code: 'DUPLICATE_EDGE'; from: string; to: string }
  | { code: 'SELF_LOOP'; nodeId: string }
  | { code: 'EDGE_NOT_FOUND'; from: string; to: string }
  | { code: 'ENTITY_NOT_FOUND'; name: string }
  | { code: 'DUPLICATE_ENTITY'; name: string }
  | {
      code: 'ENTITY_IN_USE';
      name: string;
      referencedBy: Array<{ from: string; to: string }>;
    }
  | { code: 'INVALID_REF_NODE_UPDATE' }
  | { code: 'CANVAS_NOT_FOUND'; canvasId: string }
  | { code: 'CANVAS_READ_ONLY'; canvasId: string }
  /** The project's source can't be written, so no canvas in it can be edited. */
  | { code: 'PROJECT_VIEW_ONLY' }
  | { code: 'INVALID_CROSS_SCOPE_REF'; message: string }
  | { code: 'CROSS_SCOPE_REF_NOT_FOUND'; message: string }
  | { code: 'PROTOCOL_MISMATCH'; message: string }
  | { code: 'CANVAS_ALREADY_EXISTS'; canvasId: string }
  | { code: 'UNKNOWN_SUBSYSTEM_TYPE'; type: string }
  | { code: 'INVALID_FILE_NAME'; fileName: string }
  | { code: 'FILE_NAME_TAKEN'; fileName: string }
  | { code: 'BASE_NODE_POSITION'; nodeId: string }
  /** A patch file only appends to a base zone's contains; it never replaces or deletes the base's list. */
  | { code: 'BASE_CONTAINS_REPLACE'; nodeId: string }
  /** A patch file can't remove one key of a base node's `args` while keeping the others. */
  | { code: 'BASE_ARG_REMOVAL'; nodeId: string; arg: string }
  /** The parent patch already points this subsystem at a file that did not load, so no new patch file is made for it. */
  | { code: 'PATCH_REF_UNLOADED'; nodeId: string; ref: string }
  | { code: 'JOB_NOT_FOUND'; nodeId: string; job: string }
  | { code: 'JOB_NAME_TAKEN'; nodeId: string; job: string }
  | { code: 'JOB_NAME_INVALID'; job: string }
  /** The node's type doesn't list `type` in its `implements`. */
  | { code: 'JOB_NOT_IMPLEMENTED'; nodeId: string; type: string }
  | {
      code: 'JOB_MERGE_REFUSED';
      nodeId: string;
      reason: 'zone' | 'link' | 'ref' | 'has-jobs' | 'same-node' | 'untyped';
    }
  /** A patch file edits jobs only on nodes the project added: a base node's arrows live in the base. */
  | { code: 'BASE_NODE_JOBS'; nodeId: string };

// --- Warning Codes (soft — operation succeeds) ---

export type EngineWarning =
  | { code: 'UNKNOWN_NODE_TYPE'; type: string }
  | { code: 'INVALID_ARG'; nodeId: string; job?: string; arg: string; reason: string }
  | { code: 'UNKNOWN_PORT'; nodeId: string; job?: string; port: string }
  | {
      code: 'INVALID_PORT_DIRECTION';
      nodeId: string;
      job?: string;
      port: string;
      expected: 'inbound' | 'outbound';
    }
  | { code: 'UNKNOWN_JOB_TYPE'; nodeId: string; job: string; type: string }
  | {
      code: 'JOB_TYPE_NOT_ALLOWED';
      nodeId: string;
      job: string;
      type: string;
      reason: 'not-implemented' | 'stack-type';
    }
  | { code: 'EDGE_JOB_MISSING'; nodeId: string; from: string; to: string }
  | { code: 'EDGE_JOB_UNKNOWN'; nodeId: string; job: string; from: string; to: string }
  | { code: 'ENTITY_UNREFERENCED'; name: string }
  | { code: 'VERSION_MISMATCH'; nodeId: string; type: string; constraint: string; actual: string };

// --- Result Type ---

export type EngineResult =
  | {
      ok: true;
      data: Canvas;
      patches: Patch[];
      inversePatches: Patch[];
      warnings: EngineWarning[];
    }
  | { ok: false; error: EngineError };

// --- Search Result ---

export type SearchResult =
  | {
      type: 'node';
      canvasId: string;
      nodeId: string;
      displayName: string;
      matchContext: string;
      score: number;
    }
  | {
      type: 'edge';
      canvasId: string;
      from: string;
      to: string;
      displayName: string;
      matchContext: string;
      score: number;
    }
  | {
      type: 'entity';
      canvasId: string;
      name: string;
      displayName: string;
      matchContext: string;
      score: number;
    };
