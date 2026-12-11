/**
 * Animated copy-to-clipboard button with icon morph feedback.
 * Adapted from animate-ui's CopyButton — simplified to remove
 * ButtonPrimitive and CVA dependencies.
 */

import { useState, useCallback } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { popIn } from '@/lib/motion';

interface CopyButtonProps extends React.ComponentProps<'button'> {
  content: string;
  /** How long to show the "copied" state (ms) */
  delay?: number;
  /** Icon size */
  iconSize?: number;
}

export function CopyButton({
  content,
  delay = 1500,
  iconSize = 12,
  className,
  onClick,
  ...props
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const prefersReduced = useReducedMotion();

  const handleCopy = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      onClick?.(e);
      // `navigator.clipboard` is missing outside secure contexts (plain HTTP); treat it as refused.
      if (copied || !navigator.clipboard) return;
      navigator.clipboard.writeText(content).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), delay);
      }).catch(() => {
        // Clipboard refused or unavailable: the content is on screen to copy by hand.
      });
    },
    [onClick, copied, content, delay],
  );

  const Icon = copied ? CheckIcon : CopyIcon;
  const swap = popIn(prefersReduced);
  const blur = prefersReduced
    ? {}
    : {
        initial: { ...swap.initial, filter: 'blur(2px)' },
        // Drop the filter once settled: a resting blur(0px) still rasterises the icon on its own layer.
        animate: { ...swap.animate, filter: 'blur(0px)', transitionEnd: { filter: 'none' } },
        exit: { ...swap.exit, filter: 'blur(2px)' },
      };

  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : 'Copy'}
      className={className}
      onClick={handleCopy}
      {...props}
    >
      <span className="inline-grid">
        <AnimatePresence initial={false}>
          <motion.span
            key={copied ? 'check' : 'copy'}
            className="inline-flex [grid-area:1/1]"
            {...swap}
            {...blur}
          >
            <Icon
              size={iconSize}
              className={copied ? 'text-success-foreground' : undefined}
            />
          </motion.span>
        </AnimatePresence>
      </span>
    </button>
  );
}
