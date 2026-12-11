import { resolveIcon } from './iconMap';

/** Two or more letters, digits or hyphens: an icon *name* ("Server", "box"), not a glyph ("⚙", "S"). */
const ICON_NAME = /^[A-Za-z][A-Za-z0-9-]+$/;

interface NodeIconProps {
  /** A NodeDef's `metadata.icon`: a Lucide icon name or a literal glyph such as an emoji. */
  icon: string | undefined;
  /** Shown when there is no icon, or when it names an icon this build doesn't bundle. */
  fallback: string;
  /** Applied to the Lucide icon. */
  className?: string;
}

/** Renders a NodeDef icon: the bundled Lucide icon, the glyph itself, or `fallback` — never an icon's name as text. */
export function NodeIcon({ icon, fallback, className }: NodeIconProps) {
  const Icon = resolveIcon(icon);
  // resolveIcon looks the component up in a static map; nothing is created here.
  // eslint-disable-next-line react-hooks/static-components
  if (Icon) return <Icon className={className} />;
  if (!icon || ICON_NAME.test(icon)) return <>{fallback}</>;
  return <>{icon}</>;
}
