import { MenubarItem } from '@/components/ui/menubar';
import { useSession } from '@/session';
import { useUiStore } from '@/store/uiStore';
import { useProjectWritable } from '@/store/editGate';
import { NEEDS_CONNECTION, useConnectivityStore } from '@/store/connectivityStore';
import { checkForUpdatesFromMenu } from '@/components/layout/checkForUpdatesFromMenu';

/** The items of the Registry menu: browse the community registry, and check for updates while the project is writable. */
export function RegistryMenuItems() {
  const session = useSession();
  const writable = useProjectWritable();
  const online = useConnectivityStore((s) => s.online);

  return (
    <>
      <MenubarItem onClick={() => useUiStore.getState().openRegistryPanel('community')}>
        Browse Community Registry
      </MenubarItem>
      {writable && (
        <MenubarItem disabled={!online} onClick={() => void checkForUpdatesFromMenu(session)}>
          Check for Updates{online ? "" : ` — ${NEEDS_CONNECTION}`}
        </MenubarItem>
      )}
    </>
  );
}
