import { useEffect, useId, type ReactNode } from 'react';
import { Cloud, CloudCog } from 'lucide-react';
import { useUiStore } from '@/store/uiStore';
import { BUILT_IN_NAMESPACES } from '@/core/namespaceColors';
import { isFormControl } from './hooks/useCanvasKeyboard';
import '../nodes/nodeShapes.css';
import '../nodes/zoneFrame.css';
import './CanvasKey.css';

/** The built-in outlines, each with the job it stands for. */
const OUTLINES = [
  { shape: 'rectangle', meaning: 'Runs code' },
  { shape: 'cylinder', meaning: 'Keeps data' },
  { shape: 'pipe', meaning: 'Carries messages' },
  { shape: 'stadium', meaning: 'Where requests come in' },
  { shape: 'container', meaning: 'Holds other nodes' },
] as const;

/** The two frame lines, each drawn with the canvas's own frame class. */
const ZONE_LINES = [
  { kind: 'trust', meaning: 'Trust boundary: sets a trust level' },
  { kind: 'group', meaning: 'Zone: groups' },
] as const;

const CLOUD_MARK = "On a zone: runs on someone else's infrastructure (cloud account, vendor)";

const NAMESPACE_LABELS: Record<string, string> = {
  compute: 'Compute',
  data: 'Data',
  messaging: 'Messaging',
  network: 'Network',
  client: 'Client',
  integration: 'Integration',
  security: 'Security',
  observability: 'Observability',
  ai: 'AI',
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="flex flex-col gap-1.5">
      <h3 id={id} className="font-semibold text-muted-foreground">
        {title}
      </h3>
      <ul aria-labelledby={id} className="flex flex-col gap-1.5">
        {children}
      </ul>
    </section>
  );
}

function Row({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden="true" className="canvas-key-glyph flex items-center justify-center gap-1">
        {mark}
      </span>
      <span className="text-popover-foreground">{children}</span>
    </li>
  );
}

/**
 * What the canvas's outlines, frame lines, cloud mark and namespace colors mean. Toggled by
 * the toolbar's Key item (uiStore.showCanvasKey). Rendered outside <ReactFlow>,
 * so an export never includes it.
 */
export function CanvasKey() {
  const show = useUiStore((s) => s.showCanvasKey);
  const toggle = useUiStore((s) => s.toggleCanvasKey);
  const titleId = useId();

  // While open, Escape closes the Key instead of reaching the canvas's own Escape
  // (useCanvasKeyboard: clear the selection, or go up). That handler listens on
  // window in the bubble phase; document's bubble listeners run before it.
  useEffect(() => {
    if (!show) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Left to whatever already took it (a dialog, a menu) and to a focused form control,
      // exactly where the canvas would leave it too.
      if (e.key !== 'Escape' || e.defaultPrevented || isFormControl(document.activeElement)) return;
      if (!useUiStore.getState().showCanvasKey) return;
      e.preventDefault();
      e.stopPropagation();
      useUiStore.getState().toggleCanvasKey();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [show]);

  if (!show) return null;

  return (
    <aside
      aria-labelledby={titleId}
      data-testid="canvas-key"
      className="canvas-key absolute z-20 flex w-64 flex-col rounded-lg border bg-popover text-xs shadow-md"
    >
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <h2 id={titleId} className="font-semibold text-popover-foreground">
          Key
        </h2>
        <button
          type="button"
          onClick={toggle}
          className="text-muted-foreground hover:text-popover-foreground text-base leading-none cursor-pointer"
          aria-label="Close key"
        >
          ×
        </button>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-3 pb-3">
        <Section title="Outlines">
          {OUTLINES.map(({ shape, meaning }) => (
            <Row key={shape} mark={<span className={`arch-node node-shape-${shape}`} />}>
              {meaning}
            </Row>
          ))}
        </Section>
        <Section title="Zones">
          {ZONE_LINES.map(({ kind, meaning }) => (
            <Row key={kind} mark={<span className={`zone-frame zone-frame-${kind}`} />}>
              {meaning}
            </Row>
          ))}
        </Section>
        <Section title="Cloud mark">
          <Row
            mark={
              <>
                <Cloud className="h-4 w-4 text-popover-foreground" />
                <CloudCog className="h-4 w-4 text-popover-foreground" />
              </>
            }
          >
            {CLOUD_MARK}
          </Row>
        </Section>
        <Section title="Namespace colors">
          {BUILT_IN_NAMESPACES.map((ns) => (
            <Row
              key={ns}
              mark={
                <span
                  className="h-3.5 w-3.5 rounded-sm border"
                  style={{
                    backgroundColor: `var(--color-ns-${ns}-bg)`,
                    borderColor: `var(--color-ns-${ns}-border)`,
                  }}
                />
              }
            >
              {NAMESPACE_LABELS[ns] ?? ns}
            </Row>
          ))}
        </Section>
      </div>
    </aside>
  );
}
