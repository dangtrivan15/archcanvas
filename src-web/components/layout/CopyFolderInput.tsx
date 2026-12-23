import { useEffect, useRef } from 'react';
import { useFileStore } from '@/store/fileStore';
import { registerCopyPicker } from '@/shell/openStore';

/** `webkitdirectory` isn't in React's input props; as an attribute it makes the chooser pick a folder. */
const PICKS_A_FOLDER = { webkitdirectory: '' } as Record<string, string>;

/**
 * The hidden folder input that Open… (button, ⌘O, File menu) shows on a browser without folder access.
 * The chosen folder's files go to `pickCopy`, which copies the project and opens the copy view only.
 */
export function CopyFolderInput() {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => registerCopyPicker(() => ref.current?.click()), []);

  return (
    <input
      ref={ref}
      type="file"
      multiple
      hidden
      {...PICKS_A_FOLDER}
      onChange={(e) => {
        const files = [...(e.currentTarget.files ?? [])];
        // Cleared, so picking the same folder again is a change too.
        e.currentTarget.value = '';
        void useFileStore.getState().pickCopy(files);
      }}
    />
  );
}
