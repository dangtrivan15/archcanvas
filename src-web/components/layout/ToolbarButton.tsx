import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { motion, useReducedMotion } from 'motion/react';
import { spring } from '@/lib/motion';
import type { ToolMode } from '@/store/toolStore';

/** One button of the left toolbar, with its tooltip. */
export function ToolbarButton({
  icon: Icon,
  label,
  shortcut,
  mode,
  active,
  activeMode,
  badge,
  tooltipSide,
  onClick,
  onMouseEnter,
  onMouseLeave,
}: {
  icon: LucideIcon;
  label: string;
  shortcut: string;
  /** The tool mode this button selects; it is active while `activeMode` is it. */
  mode?: ToolMode;
  active?: boolean;
  activeMode?: ToolMode;
  badge?: ReactNode;
  tooltipSide?: 'right' | 'top';
  onClick?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const prefersReduced = useReducedMotion();
  const isActive = active || (mode && activeMode === mode);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={shortcut ? `${label} (${shortcut})` : label}
          data-active={isActive ? "true" : undefined}
          className="toolbar-button relative flex items-center justify-center rounded-md text-muted-foreground pressable-icon hover:bg-accent hover:text-accent-foreground"
          style={{ width: 'var(--toolbar-button-size, 36px)', height: 'var(--toolbar-button-size, 36px)' }}
          onClick={onClick}
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
        >
          {isActive && (mode ? (
            <motion.div
              layoutId={prefersReduced ? undefined : "toolbar-mode-indicator"}
              className="absolute inset-0 rounded-md bg-accent"
              transition={spring.snappy}
            />
          ) : (
            <div className="absolute inset-0 rounded-md bg-accent" />
          ))}
          <Icon className="relative z-10 h-4 w-4" style={isActive ? { color: 'var(--color-accent-foreground)' } : undefined} />
          {badge}
        </button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide ?? "right"}>
        {shortcut ? `${label} (${shortcut})` : label}
      </TooltipContent>
    </Tooltip>
  );
}
