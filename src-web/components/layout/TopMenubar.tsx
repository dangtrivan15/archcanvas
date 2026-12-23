import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from "@/components/ui/menubar";
import { useHistoryStore } from "@/store/historyStore";
import { useCanvasStore } from "@/store/canvasStore";
import { useNavigationStore } from "@/store/navigationStore";
import { useFileStore } from "@/store/fileStore";
import { useOpenStore } from "@/shell/openStore";
import { useUiStore } from "@/store/uiStore";
import { useProjectWritable } from "@/store/editGate";
import { checkForUpdatesFromMenu } from "./checkForUpdatesFromMenu";
import { ViewOnlyChip } from "./ViewOnlyChip";
import { OfflineNote } from "./OfflineNote";
import { NEEDS_CONNECTION, useConnectivityStore } from "@/store/connectivityStore";
import { copiedWhen, sharedCopyNames } from "@/lib/relativeTime";

export function TopMenubar() {
  const projectName = useFileStore((s) => s.project?.root.data.project?.name ?? null);
  const recentProjects = useOpenStore((s) => s.recentProjects);
  const sharedNames = sharedCopyNames(recentProjects);
  // A view-only project hides what would change it; a command that can't work here isn't shown at all.
  const writable = useProjectWritable();
  const online = useConnectivityStore((s) => s.online);

  return (
    // In an iPad window the system's controls take the bar's leading end, as in native toolbars.
    <Menubar className="rounded-none border-b border-border bg-background px-2 window-controls:pl-[68px]">
      {/* Logo */}
      <div className="flex items-center px-1">
        <img src="/favicon.svg" alt="ArchCanvas" width={20} height={20} className="rounded" />
      </div>

      {projectName && (
        <span className="text-sm font-medium text-muted-foreground px-2 truncate max-w-[200px]">
          {projectName}
        </span>
      )}
      <ViewOnlyChip />
      <OfflineNote />

      {/* ------------------------------------------------------------------ */}
      {/* File                                                                */}
      {/* ------------------------------------------------------------------ */}
      <MenubarMenu>
        <MenubarTrigger className="text-sm">File</MenubarTrigger>
        <MenubarContent>
          <MenubarItem onClick={() => useOpenStore.getState().open()}>
            Open… <MenubarShortcut>⌘O</MenubarShortcut>
          </MenubarItem>
          <MenubarSub>
            <MenubarSubTrigger>Open Recent</MenubarSubTrigger>
            <MenubarSubContent>
              {recentProjects.length === 0 ? (
                <MenubarItem disabled>No recent projects</MenubarItem>
              ) : (
                recentProjects.map((rp) =>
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
                    <MenubarItem
                      key={rp.path}
                      onClick={() => useOpenStore.getState().openRecent(rp.path)}
                    >
                      {rp.name}
                    </MenubarItem>
                  ),
                )
              )}
            </MenubarSubContent>
          </MenubarSub>
          {writable && (
            <>
              <MenubarSeparator />
              <MenubarItem onClick={() => useFileStore.getState().save()}>
                Save <MenubarShortcut>⌘S</MenubarShortcut>
              </MenubarItem>
            </>
          )}
          <MenubarSeparator />
          <MenubarItem onClick={() => useUiStore.getState().openExportDialog()}>
            Export… <MenubarShortcut>⇧⌘E</MenubarShortcut>
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>

      {/* ------------------------------------------------------------------ */}
      {/* Edit                                                                */}
      {/* ------------------------------------------------------------------ */}
      {writable && (
        <MenubarMenu>
          <MenubarTrigger className="text-sm">Edit</MenubarTrigger>
          <MenubarContent>
            <MenubarItem onClick={() => useHistoryStore.getState().undo()}>
              Undo <MenubarShortcut>⌘Z</MenubarShortcut>
            </MenubarItem>
            <MenubarItem onClick={() => useHistoryStore.getState().redo()}>
              Redo <MenubarShortcut>⇧⌘Z</MenubarShortcut>
            </MenubarItem>
            <MenubarSeparator />
            <MenubarItem onClick={() => useCanvasStore.getState().deleteSelection(useNavigationStore.getState().currentCanvasId)}>
              Delete <MenubarShortcut>⌫</MenubarShortcut>
            </MenubarItem>
          </MenubarContent>
        </MenubarMenu>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* View                                                                */}
      {/* ------------------------------------------------------------------ */}
      <MenubarMenu>
        <MenubarTrigger className="text-sm">View</MenubarTrigger>
        <MenubarContent>
          <MenubarItem onClick={() => useUiStore.getState().toggleLeftPanel()}>
            Toggle Left Panel <MenubarShortcut>⌘B</MenubarShortcut>
          </MenubarItem>
          <MenubarItem onClick={() => useUiStore.getState().toggleRightPanel()}>
            Toggle Right Panel <MenubarShortcut>⇧⌘B</MenubarShortcut>
          </MenubarItem>
          <MenubarItem onClick={() => useUiStore.getState().toggleStatusBar()}>
            Toggle Status Bar <MenubarShortcut>⌘J</MenubarShortcut>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem onClick={() => useUiStore.getState().toggleFocusMode()}>
            Focus Mode <MenubarShortcut>⇧⌘F</MenubarShortcut>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem
            onClick={() => window.dispatchEvent(new CustomEvent('archcanvas:fit-view'))}
          >
            Fit View
          </MenubarItem>
          {writable && (
            <MenubarItem
              onClick={() => window.dispatchEvent(new CustomEvent('archcanvas:auto-layout'))}
            >
              Auto Layout
            </MenubarItem>
          )}
          <MenubarSeparator />
          <MenubarItem
            onClick={() => window.dispatchEvent(new CustomEvent('archcanvas:open-palette'))}
          >
            Command Palette <MenubarShortcut>⌘K</MenubarShortcut>
          </MenubarItem>
          <MenubarSeparator />
          <MenubarItem onClick={() => useUiStore.getState().openAppearanceDialog()}>
            Appearance…
          </MenubarItem>
        </MenubarContent>
      </MenubarMenu>
      {/* ------------------------------------------------------------------ */}
      {/* Registry                                                            */}
      {/* ------------------------------------------------------------------ */}
      <MenubarMenu>
        <MenubarTrigger className="text-sm">Registry</MenubarTrigger>
        <MenubarContent>
          <MenubarItem onClick={() => useUiStore.getState().openRegistryPanel('community')}>
            Browse Community Registry
          </MenubarItem>
          {writable && (
            <MenubarItem disabled={!online} onClick={() => void checkForUpdatesFromMenu()}>
              Check for Updates{online ? "" : ` — ${NEEDS_CONNECTION}`}
            </MenubarItem>
          )}
        </MenubarContent>
      </MenubarMenu>
    </Menubar>
  );
}
