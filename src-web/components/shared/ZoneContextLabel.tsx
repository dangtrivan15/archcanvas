import { useNavigationStore } from '@/store/navigationStore';
import { useFrameModel } from '@/store/frameModel';
import type { ZoneLabel } from '@/core/frames/types';

function textOf(label: ZoneLabel): string {
  const head = label.kind === 'in-zone' ? 'In zone' : 'Outside frames';
  return `${head}: ${label.zoneName}${label.trust ? ` · trust: ${label.trust}` : ''}`;
}

/** Membership no frame can show. Chrome outside the ReactFlow viewport, so an export never includes it. */
export function ZoneContextLabel() {
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const label = useFrameModel(canvasId)?.label;
  if (!label) return null;
  return (
    <div data-testid="zone-context-label" className="bg-background/80 rounded px-2 py-1 text-sm text-muted-foreground">
      {textOf(label)}
    </div>
  );
}
