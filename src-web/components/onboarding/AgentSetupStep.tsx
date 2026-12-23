import { useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { duration, ease, spring } from '@/lib/motion';
import { useSession } from '@/session';
import { agentSetupPrompt } from '@/core/onboarding/agentPrompt';

interface AgentSetupStepProps {
  onBack: () => void;
  onOpen: () => void;
}

type CopyState = 'idle' | 'copied' | 'failed';

export function AgentSetupStep({ onBack, onOpen }: AgentSetupStepProps) {
  const session = useSession();
  const prefersReduced = useReducedMotion();
  const [prompt] = useState(() => {
    const fs = session.file.getState().fs;
    return agentSetupPrompt(fs?.getName() ?? '', fs?.getPath() ?? null);
  });
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  async function handleCopy() {
    clearTimeout(resetTimer.current);
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyState('copied');
      resetTimer.current = setTimeout(() => setCopyState('idle'), 2000);
    } catch {
      // No clipboard, or permission refused: leave the text selected for a manual copy.
      setCopyState('failed');
      textareaRef.current?.focus();
      textareaRef.current?.select();
    }
  }

  return (
    <div className="flex w-full max-w-2xl flex-col gap-6 px-4">
      <motion.div
        className="text-center"
        initial={prefersReduced ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: duration.moderate, ease: ease.out }}
      >
        <h1 className="text-3xl font-bold tracking-tight">Set up with your agent</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Copy this prompt into the coding agent you use, running in this project's folder. It writes the
          architecture into <code>archcanvas/</code>, and the canvas updates and arranges itself as it does. To keep an
          arrangement, drag a node or use Auto Layout, then save.
        </p>
      </motion.div>

      <motion.div
        className="flex flex-col gap-2"
        initial={prefersReduced ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: duration.moderate, delay: 0.04, ease: ease.out }}
      >
        <textarea
          ref={textareaRef}
          readOnly
          value={prompt}
          aria-label="Prompt for your coding agent"
          className="h-64 w-full resize-none rounded-lg border border-input bg-background p-3 font-mono text-xs text-foreground"
        />
        <button
          type="button"
          onClick={handleCopy}
          className="grid justify-items-center self-end rounded-md border border-border px-3 py-1.5 text-sm transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          {copyState === 'failed' ? (
            <span>Select the text and copy it</span>
          ) : (
            <>
              {/* Both labels share one grid cell, so the right-anchored button keeps its width. */}
              <span
                aria-hidden={copyState === 'copied'}
                className={`[grid-area:1/1] transition-opacity duration-150 ease-out ${copyState === 'copied' ? 'opacity-0' : ''}`}
              >
                Copy prompt
              </span>
              <span
                aria-hidden={copyState !== 'copied'}
                className={`[grid-area:1/1] transition-opacity duration-150 ease-out ${copyState === 'copied' ? '' : 'opacity-0'}`}
              >
                Copied
              </span>
            </>
          )}
        </button>
      </motion.div>

      <motion.div
        className="flex justify-between"
        initial={prefersReduced ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: duration.moderate, delay: 0.08, ease: ease.out }}
      >
        <motion.button
          type="button"
          onClick={onBack}
          className="rounded-md border border-border px-4 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          whileHover={prefersReduced ? undefined : { x: -3 }}
          transition={spring.snappy}
        >
          Back
        </motion.button>
        <motion.button
          type="button"
          onClick={onOpen}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent/80"
          whileTap={prefersReduced ? undefined : { scale: 0.97 }}
          transition={{ duration: duration.fast, ease: ease.out }}
        >
          Open canvas
        </motion.button>
      </motion.div>
    </div>
  );
}
