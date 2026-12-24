import type { WorkbenchFeatures } from '@/workbench/features';
import { useOpenStore } from '@/shell/openStore';
import { useUiStore } from '@/store/uiStore';
import { OpenRecentItems } from './OpenRecentItems';

/**
 * Everything the website adds to the workbench. A host page provides none of it.
 * (The registry, the account segment, the banners, the theme toggle and Appearance's look join it as they leave the workbench.)
 */
export const websiteFeatures: WorkbenchFeatures = {
  open: () => useOpenStore.getState().open(),
  OpenRecentItems,
  save: (session) => session.file.getState().save(),
  openTemplates: () => useUiStore.getState().openTemplatePickerDialog(),
};
