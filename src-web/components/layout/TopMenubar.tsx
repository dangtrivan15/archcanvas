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
import { useSession, sendToCanvas } from "@/session";
import { useFileStore } from "@/store/fileStore";
import { useUiStore } from "@/store/uiStore";
import { useProjectWritable } from "@/store/editGate";
import { ViewOnlyChip } from "./ViewOnlyChip";
import { OfflineNote } from "./OfflineNote";
import { useFeatures } from "@/workbench/features";
import logoUrl from "@/assets/archcanvas-logo.svg";

export function TopMenubar() {
  const session = useSession();
  const projectName = useFileStore((s) => s.project?.root.data.project?.name ?? null);
  const features = useFeatures();
  const { save } = features;
  // A view-only project hides what would change it; a command that can't work here isn't shown at all.
  const writable = useProjectWritable();
  // A separator only divides groups that are there: Open and Open Recent, Save, then Export.
  const hasOpenGroup = !!(features.open || features.OpenRecentItems);

  return (
    // In an iPad window the system's controls take the bar's leading end, as in native toolbars.
    <Menubar className="rounded-none border-b border-border bg-background px-2 window-controls:pl-[68px]">
      {/* Logo */}
      <div className="flex items-center px-1">
        <img src={logoUrl} alt="ArchCanvas" width={20} height={20} className="rounded" />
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
          {features.open && (
            <MenubarItem onClick={() => features.open?.()}>
              Open… <MenubarShortcut>⌘O</MenubarShortcut>
            </MenubarItem>
          )}
          {features.OpenRecentItems && (
            <MenubarSub>
              <MenubarSubTrigger>Open Recent</MenubarSubTrigger>
              <MenubarSubContent>
                <features.OpenRecentItems />
              </MenubarSubContent>
            </MenubarSub>
          )}
          {writable && save && (
            <>
              {hasOpenGroup && <MenubarSeparator />}
              <MenubarItem onClick={() => save(session)}>
                Save <MenubarShortcut>⌘S</MenubarShortcut>
              </MenubarItem>
            </>
          )}
          {(hasOpenGroup || (writable && save)) && <MenubarSeparator />}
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
            <MenubarItem onClick={() => session.history.getState().undo()}>
              Undo <MenubarShortcut>⌘Z</MenubarShortcut>
            </MenubarItem>
            <MenubarItem onClick={() => session.history.getState().redo()}>
              Redo <MenubarShortcut>⇧⌘Z</MenubarShortcut>
            </MenubarItem>
            <MenubarSeparator />
            <MenubarItem onClick={() => session.canvas.getState().deleteSelection(session.navigation.getState().currentCanvasId)}>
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
            onClick={() => sendToCanvas(session, { type: 'fit-view' })}
          >
            Fit View
          </MenubarItem>
          {writable && (
            <MenubarItem
              onClick={() => sendToCanvas(session, { type: 'auto-layout' })}
            >
              Auto Layout
            </MenubarItem>
          )}
          <MenubarSeparator />
          <MenubarItem
            onClick={() => sendToCanvas(session, { type: 'open-palette' })}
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
      {features.registry && (
        <MenubarMenu>
          <MenubarTrigger className="text-sm">Registry</MenubarTrigger>
          <MenubarContent>
            <features.registry.MenuItems />
          </MenubarContent>
        </MenubarMenu>
      )}
    </Menubar>
  );
}
