import { useNavigationStore } from '@/store/navigationStore';
import { ZoneContextLabel } from '@/components/shared/ZoneContextLabel';
import { useCanvasNavigation } from '@/components/canvas/hooks/useCanvasNavigation';

export function Breadcrumb() {
  const breadcrumb = useNavigationStore((s) => s.breadcrumb);
  const { goToBreadcrumb } = useCanvasNavigation();

  return (
    <div className="absolute top-2 left-2 z-10 flex items-center gap-2">
      <div data-testid="breadcrumb" className="flex items-center gap-1 bg-background/80 rounded px-2 py-1 text-sm">
        {breadcrumb.map((entry, i) => (
          <span key={entry.canvasId} className="flex items-center gap-1">
            {i > 0 && <span className="text-muted-foreground">/</span>}
            {i < breadcrumb.length - 1 ? (
              <button
                className="text-primary hover:underline"
                onClick={() => goToBreadcrumb(i)}
              >
                {entry.displayName}
              </button>
            ) : (
              <span className="text-foreground font-medium">{entry.displayName}</span>
            )}
          </span>
        ))}
      </div>
      <ZoneContextLabel />
    </div>
  );
}
