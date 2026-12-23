import { useSession } from '@/session';
import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';
import { useCombined } from '@/store/combinedCanvas';
import { useNavigationStore } from '@/store/navigationStore';
import { unloadedRef } from '@/store/diskSyncRefs';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { asSentence } from '@/storage/errorText';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer';

/** Shown over the canvas when the subsystem on screen has no loaded file: deleted, broken, or never found. */
export function UnavailableCanvas() {
  const session = useSession();
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const project = useFileStore((s) => s.project);
  const combined = useCombined(canvasId);
  if (combined || !project || canvasId === ROOT_CANVAS_KEY || project.canvases.has(canvasId)) return null;

  const ref = unloadedRef(project, canvasId);
  const message = ref?.issue
    ? `${ref.path} cannot be loaded: ${asSentence(ref.issue.message)}`
    : "This subsystem's file isn't loaded.";

  function goToParent() {
    const { breadcrumb, goToBreadcrumb, navigateTo } = session.navigation.getState();
    const parentId = ref?.parentId ?? breadcrumb[breadcrumb.length - 2]?.canvasId ?? ROOT_CANVAS_KEY;
    const index = breadcrumb.findIndex((e) => e.canvasId === parentId);
    if (index >= 0 && index < breadcrumb.length - 1) goToBreadcrumb(index);
    else navigateTo(parentId);
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 top-12 z-10 flex justify-center px-4">
      <AnimatedBanner visible variant="error" role="status" className="pointer-events-auto rounded border">
        {message}
        <button type="button" className={BUTTON} onClick={goToParent}>
          Go to parent
        </button>
      </AnimatedBanner>
    </div>
  );
}
