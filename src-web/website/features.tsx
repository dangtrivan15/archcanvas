import type { WorkbenchFeatures } from '@/workbench/features';
import { useOpenStore } from '@/shell/openStore';
import { useUiStore } from '@/store/uiStore';
import { OpenRecentItems } from './OpenRecentItems';
import { registryFeature } from './registryFeature';
import { AccountSegment } from './AccountSegment';
import { ThemeToggle } from './ThemeToggle';
import { AppearanceLook } from './AppearanceLook';
import { WebsiteBanners } from './Banners';

/**
 * Everything the website adds to the workbench. A host page provides none of it.
 */
export const websiteFeatures: WorkbenchFeatures = {
  open: () => useOpenStore.getState().open(),
  OpenRecentItems,
  save: (session) => session.file.getState().save(),
  openTemplates: () => useUiStore.getState().openTemplatePickerDialog(),
  registry: registryFeature,
  AccountSegment,
  ThemeToggle,
  AppearanceLook,
  Banners: WebsiteBanners,
};
