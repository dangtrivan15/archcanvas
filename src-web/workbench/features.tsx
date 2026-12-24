import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { Session } from '@/session';

/**
 * What a host adds to the workbench beyond the workbench itself. Each field is a piece of UI or behaviour that only the
 * website has; a field that is absent shows nothing, so a workbench with no features is the embed's.
 */
export interface WorkbenchFeatures {
  /** File ▸ Open…, the palette's Open…, ⌘O. */
  open?: () => void;
  /** File ▸ Open Recent's items; the submenu shows only when present. */
  OpenRecentItems?: ComponentType;
  /** File ▸ Save, the palette's Save, ⌘S; still only while the project is writable. */
  save?: (session: Session) => void;
  /** The palette's New from Template…. */
  openTemplates?: () => void;
  registry?: {
    /** The Registry menu's items; the menu shows only when present. */
    MenuItems: ComponentType;
    /** The details panel's registry view. */
    Panel: ComponentType;
    /** The toolbar's registry tab badge; called unconditionally inside the tab's own component. */
    useUpdateCount: () => number;
    /** The status bar's registry indicator. */
    StatusSegment: ComponentType;
  };
  /** The status bar's sign-in. */
  AccountSegment?: ComponentType;
  /** Under the menubar, before the workbench's own banners: app update, file error. */
  Banners?: ComponentType;
  /** The toolbar's light/dark button. */
  ThemeToggle?: ComponentType;
  /** Appearance ▸ palette, mode and text size. */
  AppearanceLook?: ComponentType;
}

/** No features: what a workbench shows when nothing provides any. */
// eslint-disable-next-line react-refresh/only-export-components -- the empty value belongs with its provider; an edit here reloads the page
export const NO_FEATURES: WorkbenchFeatures = {};

const FeaturesContext = createContext<WorkbenchFeatures>(NO_FEATURES);

/**
 * Every component below shows `value`'s features. `value` must be stable (a module constant, or memoized): it feeds
 * `useMemo` and the keyboard hook's effect dependencies.
 */
export function FeaturesProvider({ value, children }: { value: WorkbenchFeatures; children: ReactNode }) {
  return <FeaturesContext value={value}>{children}</FeaturesContext>;
}

/** The nearest provider's features, or none. */
// eslint-disable-next-line react-refresh/only-export-components -- the hook belongs with its provider; an edit here reloads the page
export function useFeatures(): WorkbenchFeatures {
  return useContext(FeaturesContext);
}
