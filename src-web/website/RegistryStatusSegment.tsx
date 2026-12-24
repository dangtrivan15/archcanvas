import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Layers, AlertTriangle, ArrowLeftRight } from 'lucide-react';
import { useRegistryStore, computeEffectiveUpdateCount } from '@/store/registryStore';
import { useRegistryStatusStore } from '@/shell/registryService';
import { useUiStore } from '@/store/uiStore';
import { duration, ease } from '@/lib/motion';

/** The status bar's registry indicator: type counts, the community registry's status, and pending updates. */
export function RegistryStatusSegment() {
  const prefersReduced = useReducedMotion();
  const builtinCount = useRegistryStore((s) => s.builtinCount);
  const projectLocalCount = useRegistryStore((s) => s.projectLocalCount);
  const hasOverrides = useRegistryStore((s) => s.overrides.length > 0);
  const hasErrors = useRegistryStore((s) => s.loadErrors.length > 0);
  const availableUpdates = useRegistryStore((s) => s.availableUpdates);
  const pinnedVersions = useRegistryStatusStore((s) => s.pinnedVersions);
  const effectiveUpdateCount = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);
  const remoteStatus = useRegistryStatusStore((s) => s.remoteStatus);
  const communityTotalCount = useRegistryStatusStore((s) => s.communityTotalCount);
  const openRegistryPanel = useUiStore((s) => s.openRegistryPanel);

  return (
    <button
      data-testid="registry-indicator"
      onClick={() => openRegistryPanel()}
      className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent/50 pressable cursor-pointer"
      title={`${builtinCount} built-in${projectLocalCount > 0 ? ` + ${projectLocalCount} project` : ''} types`}
    >
      <Layers className="size-3" />
      <span
        data-testid="registry-status-dot"
        className={`inline-block w-2 h-2 rounded-full ${
          remoteStatus === 'online' ? 'bg-success-foreground' :
          remoteStatus === 'offline' ? 'bg-destructive' :
          remoteStatus === 'checking' ? 'bg-warning-foreground' :
          'bg-muted-foreground'
        }`}
      />
      <span>{builtinCount}{projectLocalCount > 0 && ` + ${projectLocalCount}`} types</span>
      {remoteStatus === 'online' && communityTotalCount > 0 && (
        <span>· {communityTotalCount} community</span>
      )}
      {hasOverrides && <ArrowLeftRight className="size-3 text-warning-foreground" />}
      {hasErrors && <AlertTriangle className="size-3 text-destructive" />}
      <AnimatePresence>
        {effectiveUpdateCount > 0 && (
          <motion.span
            data-testid="nodedef-updates-badge"
            initial={prefersReduced ? false : { opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={prefersReduced ? undefined : { opacity: 0, scale: 0.95 }}
            transition={{ duration: duration.normal, ease: ease.out }}
            className="rounded bg-warning px-1 py-0.5 text-warning-foreground font-medium"
            title="Community NodeDef updates available"
          >
            Updates ({effectiveUpdateCount})
          </motion.span>
        )}
      </AnimatePresence>
    </button>
  );
}
