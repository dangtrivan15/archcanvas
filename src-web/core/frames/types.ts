export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface Box extends Point, Size {}
export interface FrameZone {
  id: string;
  displayName: string;
  type?: string;              // node type key, e.g. 'zone/vendor'
  members: string[];          // ids on this canvas its `contains` lists (nodes and zones), file order
  parent?: string;            // enclosing frame zone id on this canvas
  depth: number;              // 0 for a top-level frame
  setsTrust: boolean;         // the zone node sets `trust` itself → heavy line
  trust?: string;             // its own level, when setsTrust
  effectiveTrust?: string;    // nearest level at or above it (trustZoneOf), possibly from another canvas
}
export interface ZoneLabel { kind: 'in-zone' | 'outside-frames'; zoneName: string; trust?: string }
export interface FrameModel {
  frames: ReadonlyMap<string, FrameZone>;
  order: readonly string[];                       // innermost first
  memberOf: ReadonlyMap<string, readonly string[]>;
  conflicts: ReadonlySet<string>;
  label?: ZoneLabel;                              // §6; also what "no frame" means in the dialog
}
export interface MembershipChange { nodeId: string; from?: string; to?: string }
