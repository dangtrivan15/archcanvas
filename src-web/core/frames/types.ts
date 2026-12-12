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
/** A zone a node belongs to without any frame on this canvas listing it. */
export interface OutsideZone { zoneName: string; trust?: string }
export interface FrameModel {
  frames: ReadonlyMap<string, FrameZone>;
  order: readonly string[];                       // innermost first
  memberOf: ReadonlyMap<string, readonly string[]>;
  conflicts: ReadonlySet<string>;
  /**
   * The canvas chrome label for implied membership: "In zone" on a subsystem canvas whose ref node
   * sits in a zone, "Outside frames" on the root while some root node falls to its `default` zone.
   */
  label?: ZoneLabel;
  /**
   * The zone a node outside every frame belongs to: the root's `default` zone (whether or not a
   * node is in it now), or on a subsystem canvas the zone its ref node sits in. What the move
   * dialog names for "outside every frame". Absent when such a node is in no zone at all.
   */
  outside?: OutsideZone;
}
export interface MembershipChange { nodeId: string; from?: string; to?: string }
