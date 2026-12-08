import { useUiStore } from '@/store/uiStore';
import { useFileStore } from '@/store/fileStore';
import { TemplatePickerDialog } from './TemplatePickerDialog';
import type { ArchTemplate } from '@/core/templates/schema';

/**
 * Connects the TemplatePickerDialog to the global UI store.
 * When a template is selected, opens a new project in a new window/tab.
 */
export function TemplatePickerDialogWrapper() {
  const open = useUiStore((s) => s.showTemplatePickerDialog);
  const close = useUiStore((s) => s.closeTemplatePickerDialog);

  async function handleSelect(template: ArchTemplate) {
    await newFromTemplate(template);
    close();
  }

  return (
    <TemplatePickerDialog
      open={open}
      onClose={close}
      onSelect={handleSelect}
    />
  );
}

/**
 * Applies a template to the current project in-place.
 */
async function newFromTemplate(template: ArchTemplate) {
  const fs = useFileStore.getState().fs;
  if (!fs) {
    console.error('[templates] Cannot apply template: no filesystem available');
    return;
  }

  try {
    const { applyTemplate } = await import('@/core/templates/apply');
    await applyTemplate(fs, template);
    await useFileStore.getState().loadProject(fs);
  } catch (err) {
    console.error('[templates] Failed to apply template:', err);
    useFileStore.setState({
      status: 'error',
      error: `Failed to apply template: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}
