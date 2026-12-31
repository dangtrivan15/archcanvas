import { useCallback, useMemo } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { Node as RFNode } from '@xyflow/react';
import type { CanvasNodeData } from '../canvas/types';
import type { PortDef } from '@/types/nodeDefSchema';
import { useShownDisplayName } from '@/store/combinedCanvas';
import { useCanvasStore } from '@/store/canvasStore';
import { useDiffStore } from '@/store/diffStore';
import { useNavigationStore } from '@/store/navigationStore';
import { NodeIcon } from './NodeIcon';
import { PortHandles } from './NodeHandles';
import { alignJobHandles } from './jobOutline';
import { JobGroups } from './JobGroups';
import { StickyNote, Code2, Ellipsis } from 'lucide-react';
import { DiffTooltip } from './DiffTooltip';
import { extractNamespace } from '@/core/namespaceColors';

type NodeRendererProps = NodeProps<RFNode<CanvasNodeData>>;

/** Compact badge on RefNode containers: changes in the canvas inside and every canvas below it */
function SubsystemDiffBadge({ canvasId }: { canvasId: string }) {
  const counts = useDiffStore((s) => s.enabled ? s.nestedCounts.get(canvasId) : undefined);
  if (!counts) return null;

  const { added, removed, modified } = counts;
  if (added + removed + modified === 0) return null;

  const parts: string[] = [];
  if (added > 0) parts.push(`+${added}`);
  if (removed > 0) parts.push(`−${removed}`);
  if (modified > 0) parts.push(`~${modified}`);

  return (
    <div className="arch-node-diff-badge diff-badge-modified" style={{ fontSize: '8px' }}>
      {parts.join(' ')}
    </div>
  );
}

const openSubsystemLabel = (name: string, count: number) =>
  `Open ${name} (${count} ${count === 1 ? 'node' : 'nodes'} inside)`;

export function NodeRenderer({ data }: NodeRendererProps) {
  const { node, nodeDef, isRef, diffStatus, keyArgs, badges, childSummary, jobGroups, jobPorts } = data;
  // Subscribe to selection state directly. Lifting this out of `data` keeps
  // mapCanvasNodes independent of selection — selecting a node only re-renders
  // the affected NodeRenderer(s), never the entire rfNodes array. See the
  // disappearing-node bug for context.
  const isSelected = useCanvasStore((s) => s.selectedNodeIds.has(node.id));
  // The node a dragged box would become a job of, were it dropped now.
  const isDropTarget = useCanvasStore((s) => s.jobDropTargetId === node.id);
  // The walk's mark on a removed node's ghost (a live one is selected instead), on the canvas it was set for.
  const shownCanvasId = useNavigationStore((s) => s.currentCanvasId);
  const isWalkFocus = useDiffStore((s) => s.walkFocus?.canvasId === shownCanvasId && s.walkFocus.id === node.id);
  // A ref node's canvas is keyed by the node's id. What it shows is the combined canvas when there is one.
  const subsystemName = useShownDisplayName(node.id, isRef);
  // Determine display name
  const displayName = (() => {
    if (isRef && 'ref' in node) {
      // Canvas map is keyed by node.id, not the ref filename
      return subsystemName ?? node.id;
    }
    return ('displayName' in node && node.displayName) ? node.displayName : node.id;
  })();

  const rawShape = isRef ? 'container' : (nodeDef?.metadata.shape ?? 'rectangle');
  const isCustomShape = typeof rawShape === 'object' && rawShape !== null && 'clipPath' in rawShape;
  const shape = isCustomShape ? 'custom' : rawShape;
  const customClipPath = isCustomShape ? (rawShape as { clipPath: string }).clipPath : undefined;
  const nodeType = !isRef && 'type' in node ? node.type : undefined;

  const ports: PortDef[] = nodeDef?.spec.ports ?? [];
  const inboundPorts = ports.filter((p) => p.direction === 'inbound');
  const outboundPorts = ports.filter((p) => p.direction === 'outbound');
  // One job draws its type's ports as the node's own, in one list per side: the type's own ports
  // first, then the job's, leaving out a name the type already has. Several jobs draw a group each,
  // and no default handle.
  const ownNames = (direction: PortDef['direction']) =>
    new Set(ports.filter((p) => p.direction === direction).map((p) => p.name));
  const jobSide = (direction: PortDef['direction']) => {
    const own = ownNames(direction);
    return (jobPorts ?? []).filter((p) => p.direction === direction && !own.has(p.name));
  };
  const sideInbound = [...inboundPorts, ...jobSide('inbound')];
  const sideOutbound = [...outboundPorts, ...jobSide('outbound')];
  const hasGroups = jobGroups !== undefined && jobGroups.length > 0;

  const alignHandles = useCallback((root: HTMLDivElement | null) => {
    if (root && jobGroups?.length) return alignJobHandles(root, shape);
  }, [jobGroups, shape]);

  // Namespace tinting — only for inline nodes (not RefNodes)
  const namespace = nodeType ? extractNamespace(nodeType) : undefined;

  // Per-instance color override — set via CSS custom properties so the CSS cascade
  // can still let diff overlay classes win (inline bg/border would beat everything).
  const instanceColor = !isRef && 'color' in node ? (node as { color?: string }).color : undefined;
  // The icons join the Tab order once their node is selected (Enter selects a focused node).
  // While hidden they must stay out of it: Tab would aim at an icon that hides again as focus
  // leaves the node, and focus would fall to the page.
  const iconTabIndex = isSelected ? 0 : -1;
  const badgeCount = badges
    ? Number(badges.hasNotes) + Number(badges.hasCodeRefs) + Number(badges.childCount > 0)
    : 0;
  const nodeStyle = useMemo(() => {
    const style: Record<string, string> = {};
    if (instanceColor) {
      style['--node-instance-bg'] = instanceColor;
      style['--node-instance-border'] = instanceColor;
    }
    // The outline's layers clip to this (nodeShapes.css); the node itself stays unclipped.
    if (customClipPath) {
      style['--node-clip-path'] = customClipPath;
    }
    if (badgeCount > 0) {
      style['--badge-count'] = String(badgeCount);
    }
    return Object.keys(style).length > 0 ? (style as unknown as React.CSSProperties) : undefined;
  }, [instanceColor, customClipPath, badgeCount]);

  const classNames = [
    'arch-node',
    `node-shape-${shape}`,
    isSelected ? 'selected' : '',
    isRef ? 'ref-node' : '',
    badgeCount > 0 ? 'has-badges' : '',
    nodeDef === undefined && !isRef && nodeType ? 'unknown-type' : '',
    diffStatus ? `diff-${diffStatus}` : '',
    isWalkFocus ? 'diff-walk-focus' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // What the node says of itself, above any job groups.
  const ownSection = (
    <>
      {/* Header: icon + display name */}
      <div className="arch-node-header">
        <span className="arch-node-header-icon" aria-hidden="true">
          <NodeIcon icon={nodeDef?.metadata.icon} fallback={isRef ? '↗' : '□'} className="h-4 w-4 inline-block" />
        </span>
        <span className="arch-node-header-name" title={displayName}>
          {displayName}
        </span>
      </div>

      {/* Multi-scope diff badge for RefNode containers */}
      {isRef && <SubsystemDiffBadge canvasId={node.id} />}

      {/* Type label (inline nodes only) */}
      {nodeType !== undefined && (
        <div className="arch-node-type">{nodeType}</div>
      )}

      {/* Key arguments — first 2 args with non-default values */}
      {keyArgs && keyArgs.length > 0 && (
        <div className="arch-node-key-args">
          {keyArgs.map((arg) => (
            <div key={arg.name} className="arch-node-key-arg">
              <span className="arch-node-key-arg-name">{arg.name}</span>
              <span className="arch-node-key-arg-value">{String(arg.value)}</span>
            </div>
          ))}
        </div>
      )}

      {/* Container mini-summary — namespace-grouped child count */}
      {isRef && childSummary && (
        <div className="arch-node-child-summary">{childSummary}</div>
      )}
    </>
  );

  return (
    <div ref={hasGroups ? alignHandles : undefined} className={classNames} data-ns={namespace} data-drop-target={isDropTarget ? 'true' : undefined} style={nodeStyle}>
      {hasGroups ? (
        // The type's own handles are spaced over this section only, so they sit beside the header, clear
        // of the groups' handles. Their box lies over the section instead of round it: the header must
        // have no positioned box round it (it lends the clip-path shapes a layer, nodeShapes.css).
        <div className="arch-node-own">
          <div className="arch-node-own-ports" data-testid="own-ports">
            <PortHandles type="target" ports={sideInbound} defaultHandle={false} />
            <PortHandles type="source" ports={sideOutbound} defaultHandle={false} />
          </div>
          <div className="arch-node-own-body">{ownSection}</div>
        </div>
      ) : (
        <>
          <PortHandles type="target" ports={sideInbound} />
          {ownSection}
        </>
      )}

      {/* Corner icons: a "…" at rest; pointed at, selected or focused, the buttons that open
          the node's notes, its code references, or the subsystem (nodeShapes.css, Canvas.tsx). */}
      {badges && badgeCount > 0 && (
        <div className="arch-node-badges">
          {badges.hasNotes && (
            <button type="button" className="arch-node-badge nodrag" data-badge="notes" tabIndex={iconTabIndex} title="Open notes" aria-label="Open notes">
              <StickyNote className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
          {badges.hasCodeRefs && (
            <button type="button" className="arch-node-badge nodrag" data-badge="codeRefs" tabIndex={iconTabIndex} title="Open code references" aria-label="Open code references">
              <Code2 className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
          {badges.childCount > 0 && (
            <button
              type="button"
              className="arch-node-badge arch-node-badge-count nodrag"
              data-badge="children"
              tabIndex={iconTabIndex}
              title={openSubsystemLabel(displayName, badges.childCount)}
              aria-label={openSubsystemLabel(displayName, badges.childCount)}
            >
              {badges.childCount}
            </button>
          )}
          <span className="arch-node-badge-more" aria-hidden="true">
            <Ellipsis className="h-3.5 w-3.5" />
          </span>
        </div>
      )}

      {/* Warning badge for unknown types */}
      {nodeDef === undefined && !isRef && nodeType && (
        <div className="arch-node-warning" role="alert">
          <span aria-hidden="true">⚠</span>
          Unknown type
        </div>
      )}

      {/* Diff status badge with tooltip */}
      {diffStatus && diffStatus !== 'unchanged' && (
        <DiffTooltip nodeId={node.id}>
          <div className={`arch-node-diff-badge diff-badge-${diffStatus}`} role="status">
            {diffStatus === 'added' && '+ Added'}
            {diffStatus === 'removed' && '− Removed'}
            {diffStatus === 'modified' && '~ Modified'}
          </div>
        </DiffTooltip>
      )}

      {hasGroups ? <JobGroups nodeId={node.id} groups={jobGroups} /> : <PortHandles type="source" ports={sideOutbound} />}
    </div>
  );
}
