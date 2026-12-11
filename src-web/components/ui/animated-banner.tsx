/**
 * Reusable animated banner for error, warning, info, and success messages.
 * Fades in and leaves instantly. Its height is never animated: banners sit in
 * the column above the canvas, so a height tween would resize the canvas on
 * every frame, and an exit animation would keep the canvas short while it
 * re-fits. The fade stays under reduced motion (rule R6: no movement to drop).
 *
 * Replaces the inline banner pattern formerly duplicated across panels
 * (ProjectGate and others) with a single, consistent implementation.
 */

import * as React from 'react';
import { cn } from '@/lib/utils';

type BannerVariant = 'error' | 'warning' | 'info' | 'success';

interface AnimatedBannerProps {
  /** Controls visibility — when falsy the banner is removed at once */
  visible: boolean;
  /** Visual variant determines color scheme */
  variant?: BannerVariant;
  /** Banner content */
  children: React.ReactNode;
  /** ARIA role override (default: 'alert' for error, 'status' otherwise) */
  role?: React.AriaRole;
  /** Additional class names */
  className?: string;
}

const variantStyles: Record<BannerVariant, string> = {
  error: 'border-destructive/30 bg-destructive/10 text-foreground',
  warning: 'border-warning-border bg-warning text-foreground',
  info: 'border-info-border bg-info text-foreground',
  success: 'border-success-border bg-success text-foreground',
};

export function AnimatedBanner({
  visible,
  variant = 'error',
  children,
  role: roleProp,
  className,
}: AnimatedBannerProps) {
  const defaultRole = variant === 'error' ? 'alert' : 'status';

  if (!visible) return null;

  return (
    <div
      key={`banner-${variant}`}
      className={cn(
        'border-b px-3 py-1.5 text-xs',
        // Fades in; height is never animated: the banners sit in the column above the
        // canvas, and a height tween would resize the canvas every frame.
        'transition-opacity duration-150 ease-out starting:opacity-0',
        variantStyles[variant],
        className,
      )}
      role={roleProp ?? defaultRole}
    >
      {children}
    </div>
  );
}
