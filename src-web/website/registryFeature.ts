import type { WorkbenchFeatures } from '@/workbench/features';
import { useRegistryStore, computeEffectiveUpdateCount } from '@/store/registryStore';
import { useRegistryStatusStore } from '@/shell/registryService';
import { RegistryPanel } from '@/components/registry/RegistryPanel';
import { RegistryMenuItems } from './RegistryMenuItems';
import { RegistryStatusSegment } from './RegistryStatusSegment';

/** The updates the toolbar's registry tab counts: those available and not dismissed. */
function useRegistryUpdateCount(): number {
  const availableUpdates = useRegistryStore((s) => s.availableUpdates);
  const pinnedVersions = useRegistryStatusStore((s) => s.pinnedVersions);
  return computeEffectiveUpdateCount(availableUpdates, pinnedVersions);
}

/** The registry the website adds to the workbench: its menu, details view, toolbar badge and status indicator. */
export const registryFeature: NonNullable<WorkbenchFeatures['registry']> = {
  MenuItems: RegistryMenuItems,
  Panel: RegistryPanel,
  useUpdateCount: useRegistryUpdateCount,
  StatusSegment: RegistryStatusSegment,
};
