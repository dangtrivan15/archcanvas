import { enablePatches } from 'immer';
import { useEffect, useLayoutEffect } from 'react';
import { ProjectGate } from "@/components/layout/ProjectGate";
import { CopyFolderInput } from "@/components/layout/CopyFolderInput";
import { ReplaceCopyDialog } from "@/components/layout/ReplaceCopyDialog";
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { Workbench } from '@/workbench/Workbench';
import { FeaturesProvider } from '@/workbench/features';
import { websiteFeatures } from '@/website/features';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { useSession } from '@/session';
import { useGuest } from '@/guest';
import { startRegistryService } from '@/shell/registryService';
import { useFileStore } from '@/store/fileStore';
import { useUiStore, watchBoxWidth } from '@/store/uiStore';
import { TemplatePickerDialogWrapper } from '@/components/templates/TemplatePickerDialogWrapper';
import { RegistryStatusDialog } from '@/components/RegistryStatusDialog';
import { InstallNodeDefDialog } from '@/components/InstallNodeDefDialog';
import { PublishNodeDefDialog } from '@/components/PublishNodeDefDialog';
import { useAuthStore } from '@/store/authStore';
import { forgetAiKeys } from '@/core/forgetAiKeys';

enablePatches();

/** The website: the workbench with every feature only the website has. */
export function App() {
  return (
    <FeaturesProvider value={websiteFeatures}>
      <Website />
    </FeaturesProvider>
  );
}

function Website() {
  const session = useSession();
  const guest = useGuest();

  // C10: App-level keyboard shortcuts (Cmd+S, Cmd+O, Cmd+Shift+S)
  useAppKeyboard(websiteFeatures);

  // Project gate: check if a filesystem is bound
  const fs = useFileStore((s) => s.fs);
  const status = useFileStore((s) => s.status);

  // C8.2: Reactive document title — "● {name} — ArchCanvas" when dirty
  const projectName = useFileStore(
    (s) => s.project?.root.data.project?.name ?? null,
  );
  const dirtyCanvases = useFileStore((s) => s.dirtyCanvases);
  const isDirty = dirtyCanvases.size > 0;

  useEffect(() => {
    if (!projectName) {
      document.title = 'ArchCanvas';
    } else if (isDirty) {
      document.title = `\u25CF ${projectName} \u2014 ArchCanvas`;
    } else {
      document.title = `${projectName} \u2014 ArchCanvas`;
    }
  }, [projectName, isDirty]);

  // C9.7: beforeunload — trigger native browser dialog when dirty
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (session.file.getState().isDirty()) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [session]);

  useEffect(() => {
    // The registry status poll, and each project's registry follow-up work.
    const stopRegistryService = startRegistryService();

    return () => {
      stopRegistryService();
    };
  }, []);

  // Earlier versions kept per-provider API keys in localStorage; drop them.
  useEffect(() => {
    forgetAiKeys();
  }, []);

  // Hydrate auth state from localStorage on app start
  useEffect(() => {
    useAuthStore.getState()._hydrate();
  }, []);

  // Auto-open the registry panel (community tab) when URL contains ?nodedef=
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('nodedef')) {
      useUiStore.getState().openRegistryPanel();
    }
  }, []);

  // Below OVERLAY_BREAKPOINT_PX the details panel opens over the canvas. Known before the panels mount.
  useLayoutEffect(() => watchBoxWidth(guest), [guest]);

  // If no filesystem is bound, show the project gate
  if (!fs) {
    return <ProjectGate />;
  }

  // If the project directory is empty, show the onboarding wizard
  if (status === 'needs_onboarding') {
    return <OnboardingWizard />;
  }

  // A load in progress, or a reload of the project that failed (e.g. a template applied over it): ProjectGate
  // shows the loading text or the error. An open or onboarding that fails ends on the start screen instead,
  // in a fresh session.
  if (status === 'error' || status === 'loading') {
    return <ProjectGate />;
  }

  return (
    <div className="flex h-screen flex-col">
      <Workbench key={session.id} />
      <TemplatePickerDialogWrapper />
      <RegistryStatusDialog />
      <InstallNodeDefDialog />
      <PublishNodeDefDialog />
      {/* Open… and ⌘O without folder access, with a project open */}
      <CopyFolderInput />
      <ReplaceCopyDialog />
    </div>
  );
}
