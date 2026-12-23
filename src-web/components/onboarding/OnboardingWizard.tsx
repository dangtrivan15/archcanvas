import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useOpenStore } from '@/shell/openStore';
import { InitMethodStep } from './InitMethodStep';
import { AgentSetupStep } from './AgentSetupStep';
import { TemplatePickerStep } from './TemplatePickerStep';
import type { ArchTemplate } from '@/core/templates/schema';
import { duration, ease } from '@/lib/motion';
import { FileErrorBanner } from '@/components/layout/FileErrorBanner';

type WizardStep = 'init-method' | 'agent-setup' | 'template-picker';

// Forward (+1) enters from the right and leaves to the left; Back (−1) mirrors it.
// Functions of `custom`, so a step that is already leaving follows the latest direction.
const stepVariants = {
  enter: (dir: number) => ({ x: 50 * dir, opacity: 0 }),
  center: { x: 0, opacity: 1 },
  exit: (dir: number) => ({ x: -50 * dir, opacity: 0 }),
};

export function OnboardingWizard() {
  const [step, setStep] = useState<WizardStep>('init-method');
  const [direction, setDirection] = useState(1);
  const prefersReduced = useReducedMotion();

  function goForward(target: WizardStep) {
    setDirection(1);
    setStep(target);
  }

  function goBack() {
    setDirection(-1);
    setStep('init-method');
  }

  function handleTemplateSelect(template: ArchTemplate) {
    useOpenStore.getState().completeOnboarding('template', template);
  }

  return (
    <div className="relative flex h-screen flex-col items-center justify-center bg-background text-foreground">
      <FileErrorBanner className="absolute top-4 w-96 rounded-md border px-4 py-3 text-sm" />
      {/* popLayout takes the leaving step out of layout: the two steps never stack. */}
      <AnimatePresence custom={direction} mode="popLayout">
        <motion.div
          key={step}
          custom={direction}
          variants={stepVariants}
          initial={prefersReduced ? false : 'enter'}
          animate="center"
          exit={prefersReduced ? undefined : 'exit'}
          transition={{ duration: duration.moderate, ease: ease.out }}
        >
          {step === 'init-method' && (
            <InitMethodStep
              onExit={() => useOpenStore.getState().cancelOnboarding()}
              onBlankCanvas={() => useOpenStore.getState().completeOnboarding('blank')}
              onAgentSetup={() => goForward('agent-setup')}
              onTemplate={() => goForward('template-picker')}
            />
          )}
          {step === 'agent-setup' && (
            <AgentSetupStep
              onBack={goBack}
              onOpen={() => useOpenStore.getState().completeOnboarding('agent')}
            />
          )}
          {step === 'template-picker' && (
            <TemplatePickerStep
              onBack={goBack}
              onSelect={handleTemplateSelect}
            />
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
