import { motion, useReducedMotion } from 'motion/react';

interface InitMethodStepProps {
  onExit: () => void;
  onBlankCanvas: () => void;
  onAgentSetup: () => void;
  onTemplate: () => void;
}

export function InitMethodStep({ onExit, onBlankCanvas, onAgentSetup, onTemplate }: InitMethodStepProps) {
  const prefersReduced = useReducedMotion();

  return (
    <div className="flex flex-col items-center gap-6">
      {/* Escape hatch: opened the wrong folder? Return to the ProjectGate,
          which offers Open Folder, Open Recent, and templates. */}
      <motion.button
        type="button"
        onClick={onExit}
        data-testid="onboarding-exit"
        className="self-start text-sm text-muted-foreground transition-colors hover:text-foreground"
        initial={prefersReduced ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.2 }}
        whileHover={prefersReduced ? undefined : { x: -3 }}
      >
        ← Open a different project
      </motion.button>

      <div className="text-center">
        <motion.h1
          className="text-3xl font-bold tracking-tight"
          initial={prefersReduced ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, delay: 0.05 }}
        >
          Welcome to ArchCanvas
        </motion.h1>
        <motion.p
          className="mt-2 text-sm text-muted-foreground"
          initial={prefersReduced ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, delay: 0.12 }}
        >
          Choose how you'd like to start your architecture diagram
        </motion.p>
      </div>

      <div className="flex gap-4">
        {/* Agent setup card */}
        <motion.button
          onClick={onAgentSetup}
          className="flex w-64 flex-col items-center gap-3 rounded-lg border border-border bg-background p-6 text-left transition-colors hover:bg-accent hover:text-accent-foreground"
          initial={prefersReduced ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, delay: 0.2 }}
          whileHover={prefersReduced ? undefined : { y: -4, boxShadow: '0 8px 25px rgba(0,0,0,0.1)' }}
          whileTap={prefersReduced ? undefined : { scale: 0.98 }}
        >
          <div className="text-4xl">🤖</div>
          <div className="text-center">
            <div className="font-semibold">Set up with your agent</div>
            <p className="mt-1 text-xs text-muted-foreground">
              Your coding agent maps the codebase; the canvas updates live
            </p>
          </div>
        </motion.button>

        {/* Blank Canvas card */}
        <motion.button
          onClick={onBlankCanvas}
          className="flex w-64 flex-col items-center gap-3 rounded-lg border border-border bg-background p-6 text-left transition-colors hover:bg-accent hover:text-accent-foreground"
          initial={prefersReduced ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, delay: 0.35 }}
          whileHover={prefersReduced ? undefined : { y: -4, boxShadow: '0 8px 25px rgba(0,0,0,0.1)' }}
          whileTap={prefersReduced ? undefined : { scale: 0.98 }}
        >
          <div className="text-4xl">📄</div>
          <div className="text-center">
            <div className="font-semibold">Blank Canvas</div>
            <p className="mt-1 text-xs text-muted-foreground">
              Start with an empty canvas and add nodes manually.
            </p>
          </div>
        </motion.button>

        {/* Start from Template card */}
        <motion.button
          onClick={onTemplate}
          className="flex w-64 flex-col items-center gap-3 rounded-lg border border-border bg-background p-6 text-left transition-colors hover:bg-accent hover:text-accent-foreground"
          initial={prefersReduced ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2, delay: 0.5 }}
          whileHover={prefersReduced ? undefined : { y: -4, boxShadow: '0 8px 25px rgba(0,0,0,0.1)' }}
          whileTap={prefersReduced ? undefined : { scale: 0.98 }}
        >
          <div className="text-4xl">📐</div>
          <div className="text-center">
            <div className="font-semibold">Start from Template</div>
            <p className="mt-1 text-xs text-muted-foreground">
              Choose from pre-built architecture patterns like microservices, serverless, or data pipelines.
            </p>
          </div>
        </motion.button>
      </div>
    </div>
  );
}
