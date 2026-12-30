import type { NodeProps } from '@xyflow/react';
import type { Node as RFNode } from '@xyflow/react';
import type { CanvasNodeData } from '../canvas/types';
import { useCanvasStore } from '@/store/canvasStore';
import { useDiffStore } from '@/store/diffStore';
import { useNavigationStore } from '@/store/navigationStore';
import { FRAME_RADIUS, FRAME_LABEL_BAND } from '@/core/frames/geometry';
import { NodeIcon } from './NodeIcon';
import { PortHandles } from './NodeHandles';

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/** One zone drawn as a frame: a line round its members, a label top left. No fill, so what's inside stays clickable. */
export function ZoneFrameRenderer({ data }: NodeProps<RFNode<CanvasNodeData>>) {
  const { node, nodeDef, frame, diffStatus } = data;
  const isSelected = useCanvasStore((s) => s.selectedNodeIds.has(node.id));
  // The walk's mark on a removed zone's ghost, on the canvas it was set for.
  const shownCanvasId = useNavigationStore((s) => s.currentCanvasId);
  const isWalkFocus = useDiffStore((s) => s.walkFocus?.canvasId === shownCanvasId && s.walkFocus.id === node.id);
  if (!frame) return null;

  const name = ('displayName' in node && node.displayName) || node.id;
  const classNames = [
    'zone-frame',
    frame.setsTrust ? 'zone-frame-trust' : 'zone-frame-group',
    isSelected ? 'selected' : '',
    frame.locked ? 'zone-frame-locked' : '',
    diffStatus ? `diff-${diffStatus}` : '',
    frame.ghost ? 'zone-frame-ghost' : '',
    isWalkFocus ? 'diff-walk-focus' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const ports = nodeDef?.spec.ports ?? [];

  // DOM order is hit-test order: the line strips come before the handles so a connection can start on the line.
  return (
    <div className={classNames} style={{ width: frame.width, height: frame.height, borderRadius: FRAME_RADIUS }}>
      {SIDES.map((side) => (
        <div key={side} className="zone-frame-hit" data-side={side} />
      ))}
      <div className="zone-frame-label" style={{ height: FRAME_LABEL_BAND }}>
        <span className="zone-frame-icon" aria-hidden="true">
          <NodeIcon icon={nodeDef?.metadata.icon} fallback="□" className="h-4 w-4" />
        </span>
        <span className="zone-frame-name" title={name}>{name}</span>
        {frame.setsTrust && frame.trust && <span className="zone-frame-tag">trust: {frame.trust}</span>}
      </div>
      <PortHandles type="target" ports={ports.filter((p) => p.direction === 'inbound')} />
      <PortHandles type="source" ports={ports.filter((p) => p.direction === 'outbound')} />
    </div>
  );
}
