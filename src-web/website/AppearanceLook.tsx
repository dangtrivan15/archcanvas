import { Sun, Moon, Monitor, Check } from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { popIn, spring } from '@/lib/motion';
import { useThemeStore } from '@/store/themeStore';
import { useThemeToggler } from '@/components/ui/theme-toggler';
import { palettes } from '@/core/theme/palettes';
import type { ThemePalette } from '@/core/theme/types';
import { OPTION_FOCUS } from '@/components/appearanceOptionFocus';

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

/** Appearance's look: the color palette, the mode, and the UI scale. Its layout section stays in the dialog. */
export function AppearanceLook() {
  const currentPalette = useThemeStore((s) => s.palette);
  const currentMode = useThemeStore((s) => s.mode);
  const currentUiScale = useThemeStore((s) => s.uiScale);
  const resolvedMode = useThemeStore((s) => s.getResolvedMode());
  const setPalette = useThemeStore((s) => s.setPalette);
  const setUiScale = useThemeStore((s) => s.setUiScale);
  const prefersReduced = useReducedMotion();
  const { toggleTheme } = useThemeToggler('ltr');
  // Built per render: some unit tests mock lucide-react with a few icons, and the module must load without them.
  const MODE_OPTIONS = [
    { value: 'light' as const, icon: Sun, label: 'Light' },
    { value: 'dark' as const, icon: Moon, label: 'Dark' },
    { value: 'system' as const, icon: Monitor, label: 'System' },
  ];

  return (
    <>
      {/* Color Palette */}
      <div className="space-y-2">
        <p className="text-sm font-medium text-card-foreground">Color Palette</p>
        <div className="grid grid-cols-3 gap-2">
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
    </>
  );
}
