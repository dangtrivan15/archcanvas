import { useRef } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sun, Moon, Monitor, Check } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { popIn, spring } from '@/lib/motion';
import { useUiStore } from '@/store/uiStore';
import type { SidebarWidthPreset } from '@/core/theme/layoutProfiles';
import { useThemeStore } from '@/store/themeStore';
import { useThemeToggler } from '@/components/ui/theme-toggler';
import { palettes } from '@/core/theme/palettes';
import type { ThemePalette } from '@/core/theme/types';
import { LAYOUT_PROFILES, LAYOUT_PROFILE_IDS, settingsMatchProfile } from '@/core/theme/layoutProfiles';

const MODE_OPTIONS = [
  { value: 'light' as const, icon: Sun, label: 'Light' },
  { value: 'dark' as const, icon: Moon, label: 'Dark' },
  { value: 'system' as const, icon: Monitor, label: 'System' },
];

const DENSITY_OPTIONS = [
  { value: 'compact' as const, label: 'Compact' },
  { value: 'comfortable' as const, label: 'Comfortable' },
  { value: 'expanded' as const, label: 'Expanded' },
];

/** Outer ring with a gap: never mistaken for the inner stroke that marks the selected option. */
const OPTION_FOCUS =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card';

const SIDEBAR_WIDTH_OPTIONS: { value: SidebarWidthPreset; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'standard', label: 'Standard' },
  { value: 'wide', label: 'Wide' },
];

/** Show 4 representative swatches from a palette */
function PaletteSwatches({ palette, resolvedMode }: { palette: ThemePalette; resolvedMode: 'light' | 'dark' }) {
  const prefersReduced = useReducedMotion();
  const tokens = resolvedMode === 'dark' ? palette.dark : palette.light;
  // `ring` is each palette's official accent; `primary` may be a darker shade kept for text contrast.
  const colors = [tokens.ring, tokens.accent, tokens.edgeAsync, tokens.nodeSelectedBorder];
  return (
    <div className="flex gap-1.5 mt-1.5">
      {colors.map((color, i) => (
        <motion.div
          key={i}
          className="size-3.5 rounded-full border border-border/50"
          style={{ backgroundColor: color }}
          whileHover={prefersReduced ? undefined : { scale: 1.15 }}
          transition={spring.snappy}
        />
      ))}
    </div>
  );
}

export function AppearanceDialog() {
  const open = useUiStore((s) => s.showAppearanceDialog);
  const close = useUiStore((s) => s.closeAppearanceDialog);

  const currentPalette = useThemeStore((s) => s.palette);
  const currentMode = useThemeStore((s) => s.mode);
  const currentUiScale = useThemeStore((s) => s.uiScale);
  const currentDensity = useThemeStore((s) => s.statusBarDensity);
  const resolvedMode = useThemeStore((s) => s.getResolvedMode());

  const currentSidebarWidth = useUiStore((s) => s.sidebarWidthPreset);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidthPreset);

  const applyProfile = useThemeStore((s) => s.applyLayoutProfile);
  const currentToolbarSize = useThemeStore((s) => s.toolbarButtonSize);
  const currentNodeTextScale = useThemeStore((s) => s.nodeTextScale);

  const setPalette = useThemeStore((s) => s.setPalette);
  const setUiScale = useThemeStore((s) => s.setUiScale);
  const setDensity = useThemeStore((s) => s.setStatusBarDensity);

  const prefersReduced = useReducedMotion();
  const { toggleTheme } = useThemeToggler('ltr');

  const profileGridRef = useRef<HTMLDivElement>(null);
  const paletteGridRef = useRef<HTMLDivElement>(null);

  // Start on the current choice, not the first card: focus on "Compact" read as selecting it.
  const focusCurrentChoice = (event: Event) => {
    const current =
      profileGridRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
      paletteGridRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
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

        {/* Color Palette */}
        <div className="space-y-2">
          <p className="text-sm font-medium text-card-foreground">Color Palette</p>
          <div ref={paletteGridRef} className="grid grid-cols-3 gap-2">
            {palettes.map((p) => (
              <button
                key={p.id}
                data-palette={p.id}
                aria-pressed={currentPalette === p.id}
                onClick={() => setPalette(p.id)}
                className={`relative rounded-lg border p-3 text-left text-xs transition-colors hover:bg-accent/50 ${OPTION_FOCUS} ${
                  currentPalette === p.id
                    ? 'border-indicator bg-accent inset-ring inset-ring-indicator'
                    : 'border-border'
                }`}
              >
                <AnimatePresence initial={false}>
                  {currentPalette === p.id && (
                    <motion.div
                      key="check"
                      {...popIn(prefersReduced)}
                      className="absolute top-2 right-2"
                    >
                      <Check className="size-3.5 text-primary" />
                    </motion.div>
                  )}
                </AnimatePresence>
                <span className="font-medium text-card-foreground">{p.name}</span>
                <PaletteSwatches palette={p} resolvedMode={resolvedMode} />
              </button>
            ))}
          </div>
        </div>

        {/* Mode */}
        <div className="space-y-2">
          <p className="text-sm font-medium text-card-foreground">Mode</p>
          <div className="flex gap-2">
            {MODE_OPTIONS.map(({ value, icon: Icon, label }) => (
              <button
                key={value}
                aria-pressed={currentMode === value}
                onClick={() => toggleTheme(value)}
                className={`relative flex flex-1 items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium transition-colors ${OPTION_FOCUS} ${
                  currentMode === value
                    ? 'border-indicator text-card-foreground inset-ring inset-ring-indicator'
                    : 'border-border text-muted-foreground hover:bg-accent/50'
                }`}
              >
                {currentMode === value && (
                  <motion.div
                    layoutId={prefersReduced ? undefined : 'mode-indicator'}
                    className="absolute inset-0 rounded-md bg-accent/30"
                    transition={spring.snappy}
                  />
                )}
                <Icon className="relative z-10 size-3.5" />
                <span className="relative z-10">{label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* UI Scale */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-card-foreground">UI Scale</p>
            <span className="text-xs text-muted-foreground">{currentUiScale}%</span>
          </div>
          <input
            type="range"
            min={80}
            max={150}
            step={5}
            value={currentUiScale}
            onChange={(e) => setUiScale(Number(e.target.value))}
            data-testid="ui-scale-slider"
            className="w-full accent-primary"
          />
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>80%</span>
            <span>150%</span>
          </div>
        </div>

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
