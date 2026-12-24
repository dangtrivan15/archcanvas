import { useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Check } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { popIn, spring } from '@/lib/motion';
import { useUiStore } from '@/store/uiStore';
import type { SidebarWidthPreset } from '@/core/theme/layoutProfiles';
import { useThemeStore } from '@/store/themeStore';
import { OPTION_FOCUS } from '@/components/appearanceOptionFocus';
import { useFeatures } from '@/workbench/features';
import { LAYOUT_PROFILES, LAYOUT_PROFILE_IDS, settingsMatchProfile } from '@/core/theme/layoutProfiles';

const DENSITY_OPTIONS = [
  { value: 'compact' as const, label: 'Compact' },
  { value: 'comfortable' as const, label: 'Comfortable' },
  { value: 'expanded' as const, label: 'Expanded' },
];


const SIDEBAR_WIDTH_OPTIONS: { value: SidebarWidthPreset; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'standard', label: 'Standard' },
  { value: 'wide', label: 'Wide' },
];

export function AppearanceDialog() {
  const features = useFeatures();
  const open = useUiStore((s) => s.showAppearanceDialog);
  const close = useUiStore((s) => s.closeAppearanceDialog);

  const currentUiScale = useThemeStore((s) => s.uiScale);
  const currentDensity = useThemeStore((s) => s.statusBarDensity);

  const currentSidebarWidth = useUiStore((s) => s.sidebarWidthPreset);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidthPreset);

  const applyProfile = useThemeStore((s) => s.applyLayoutProfile);
  const currentToolbarSize = useThemeStore((s) => s.toolbarButtonSize);
  const currentNodeTextScale = useThemeStore((s) => s.nodeTextScale);

  const setDensity = useThemeStore((s) => s.setStatusBarDensity);

  const prefersReduced = useReducedMotion();

  const profileGridRef = useRef<HTMLDivElement>(null);

  // Start on the current choice, not the first card: focus on "Compact" read as selecting it.
  const focusCurrentChoice = (event: Event) => {
    const current =
      profileGridRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
      profileGridRef.current?.closest('[role="dialog"]')?.querySelector<HTMLElement>('[data-palette][aria-pressed="true"]');
    if (current) {
      event.preventDefault();
      current.focus();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent onOpenAutoFocus={focusCurrentChoice}>
        <DialogHeader>
          <DialogTitle>Appearance</DialogTitle>
        </DialogHeader>

        {/* Layout Profile */}
        <div className="space-y-2">
          <p className="text-sm font-medium text-card-foreground">Layout Profile</p>
          <div ref={profileGridRef} className="grid grid-cols-3 gap-2">
            {LAYOUT_PROFILE_IDS.map((profileId) => {
              const profile = LAYOUT_PROFILES[profileId];
              const isActive = settingsMatchProfile(profile, {
                uiScale: currentUiScale,
                statusBarDensity: currentDensity,
                sidebarWidthPreset: currentSidebarWidth,
                toolbarButtonSize: currentToolbarSize,
                nodeTextScale: currentNodeTextScale,
              });
              return (
                <button
                  key={profileId}
                  data-profile={profileId}
                  aria-pressed={isActive}
                  onClick={() => applyProfile(profileId)}
                  className={`relative rounded-lg border p-3 text-left text-xs transition-colors hover:bg-accent/50 ${OPTION_FOCUS} ${
                    isActive
                      ? 'border-indicator bg-accent inset-ring inset-ring-indicator'
                      : 'border-border'
                  }`}
                >
                  <AnimatePresence initial={false}>
                    {isActive && (
                      <motion.div
                        key="check"
                        {...popIn(prefersReduced)}
                        className="absolute top-2 right-2"
                      >
                        <Check className="size-3.5 text-primary" />
                      </motion.div>
                    )}
                  </AnimatePresence>
                  <span className="font-medium text-card-foreground">{profile.name}</span>
                  <p className="text-muted-foreground mt-0.5">{profile.description}</p>
                </button>
              );
            })}
          </div>
        </div>

        {features.AppearanceLook && <features.AppearanceLook />}

        {/* Status Bar Density */}
        <div className="space-y-2">
          <p className="text-sm font-medium text-card-foreground">Status Bar Density</p>
          <div className="flex gap-2">
            {DENSITY_OPTIONS.map(({ value, label }) => (
              <button
                key={value}
                data-density={value}
                aria-pressed={currentDensity === value}
                onClick={() => setDensity(value)}
                className={`relative flex flex-1 items-center justify-center rounded-md border px-3 py-2 text-xs font-medium transition-colors ${OPTION_FOCUS} ${
                  currentDensity === value
                    ? 'border-indicator text-card-foreground inset-ring inset-ring-indicator'
                    : 'border-border text-muted-foreground hover:bg-accent/50'
                }`}
              >
                {currentDensity === value && (
                  <motion.div
                    layoutId={prefersReduced ? undefined : 'density-indicator'}
                    className="absolute inset-0 rounded-md bg-accent/30"
                    transition={spring.snappy}
                  />
                )}
                <span className="relative z-10">{label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Sidebar Width */}
        <div className="space-y-2">
          <p className="text-sm font-medium text-card-foreground">Sidebar Width</p>
          <div className="flex gap-2">
            {SIDEBAR_WIDTH_OPTIONS.map(({ value, label }) => (
              <button
                key={value}
                data-sidebar-width={value}
                aria-pressed={currentSidebarWidth === value}
                onClick={() => setSidebarWidth(value)}
                className={`relative flex flex-1 items-center justify-center rounded-md border px-3 py-2 text-xs font-medium transition-colors ${OPTION_FOCUS} ${
                  currentSidebarWidth === value
                    ? 'border-indicator text-card-foreground inset-ring inset-ring-indicator'
                    : 'border-border text-muted-foreground hover:bg-accent/50'
                }`}
              >
                {currentSidebarWidth === value && (
                  <motion.div
                    layoutId={prefersReduced ? undefined : 'sidebar-width-indicator'}
                    className="absolute inset-0 rounded-md bg-accent/30"
                    transition={spring.snappy}
                  />
                )}
                <span className="relative z-10">{label}</span>
              </button>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
