import { MenubarItem, MenubarShortcut } from '@/components/ui/menubar';
import { useOpenStore } from '@/shell/openStore';
import { copiedWhen, sharedCopyNames } from '@/lib/relativeTime';

/** The items of File ▸ Open Recent: the projects and view-only copies the website remembers. */
export function OpenRecentItems() {
  const recentProjects = useOpenStore((s) => s.recentProjects);
  const sharedNames = sharedCopyNames(recentProjects);

  if (recentProjects.length === 0) return <MenubarItem disabled>No recent projects</MenubarItem>;
  return recentProjects.map((rp) =>
    rp.kind === 'copy' && rp.copyId ? (
      // A copy opens here, from the site's storage: a view-only project has nothing unsaved to lose.
      <MenubarItem
        key={rp.path}
        title={rp.copiedAt === undefined ? undefined : `Copied ${new Date(rp.copiedAt).toLocaleString()}`}
        onClick={() => useOpenStore.getState().openCopy(rp.copyId!)}
      >
        {rp.name}
        {rp.copiedAt !== undefined && (
          <MenubarShortcut>view only · copied {copiedWhen(rp.copiedAt, sharedNames.has(rp.name))}</MenubarShortcut>
        )}
      </MenubarItem>
    ) : (
      <MenubarItem key={rp.path} onClick={() => useOpenStore.getState().openRecent(rp.path)}>
        {rp.name}
      </MenubarItem>
    ),
  );
}
