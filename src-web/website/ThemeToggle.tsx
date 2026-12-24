import { Sun, Moon, Monitor } from 'lucide-react';
import { useThemeStore } from '@/store/themeStore';
import { useThemeToggler } from '@/components/ui/theme-toggler';
import { ToolbarButton } from '@/components/layout/ToolbarButton';

/** The toolbar's light/dark button: it cycles light, dark and system, with the page's view transition. */
export function ThemeToggle() {
  const themeMode = useThemeStore((s) => s.mode);
  const resolvedMode = useThemeStore((s) => s.getResolvedMode());
  const { toggleTheme } = useThemeToggler('ltr');
  const icon = themeMode === 'system' ? Monitor : resolvedMode === 'dark' ? Moon : Sun;
  const label = themeMode === 'system' ? 'System (auto)' : themeMode === 'dark' ? 'Dark mode' : 'Light mode';

  return (
    <ToolbarButton
      key={label}
      icon={icon}
      label={label}
      shortcut=""
      onClick={() => {
        const { mode } = useThemeStore.getState();
        const next = mode === 'light' ? 'dark' : mode === 'dark' ? 'system' : 'light';
        toggleTheme(next);
      }}
    />
  );
}
