import { screen, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Store mocks
// ---------------------------------------------------------------------------

const mockCompleteOnboarding = vi.fn();

vi.mock('@/store/fileStore', () => {
  const store = Object.assign(
    vi.fn((sel: any) =>
      sel({
        fs: null,
      }),
    ),
    {
      getState: () => ({
        fs: null,
      }),
    },
  );
  return { useFileStore: store, createFileStore: () => store };
});

// The wizard's error banner reads the page's failure; there is none here.
vi.mock('@/shell/openStore', () => ({
  useOpenStore: Object.assign(
    vi.fn((sel: any) => sel({ error: null, errorCard: false })),
    { getState: () => ({ error: null, errorCard: false, completeOnboarding: mockCompleteOnboarding }) },
  ),
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { InitMethodStep } from '@/components/onboarding/InitMethodStep';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OnboardingWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders Step 1 (InitMethodStep) by default', () => {
    renderInSession(<OnboardingWizard />, session);
    expect(screen.getByText('Welcome to ArchCanvas')).toBeInTheDocument();
    expect(screen.getByText('Blank Canvas')).toBeInTheDocument();
    expect(screen.getByText('Start from Template')).toBeInTheDocument();
  });

  it('the first card is "Set up with your agent" and no "AI Analyze" remains', () => {
    renderInSession(<OnboardingWizard />, session);
    const titles = screen.getAllByText(/Set up with your agent|Blank Canvas|Start from Template/);
    expect(titles[0].textContent).toBe('Set up with your agent');
    expect(screen.queryByText(/AI Analyze/)).not.toBeInTheDocument();
  });

  it('clicking "Blank Canvas" calls completeOnboarding("blank")', () => {
    renderInSession(<OnboardingWizard />, session);
    fireEvent.click(screen.getByText('Blank Canvas'));
    expect(mockCompleteOnboarding).toHaveBeenCalledWith('blank');
  });

  it('clicking "Set up with your agent" shows the agent step', () => {
    renderInSession(<OnboardingWizard />, session);
    fireEvent.click(screen.getByText('Set up with your agent'));
    expect(screen.getByRole('button', { name: 'Open canvas' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeInTheDocument();
  });

  it('"Open canvas" calls completeOnboarding("agent")', () => {
    renderInSession(<OnboardingWizard />, session);
    fireEvent.click(screen.getByText('Set up with your agent'));
    fireEvent.click(screen.getByRole('button', { name: 'Open canvas' }));
    expect(mockCompleteOnboarding).toHaveBeenCalledWith('agent');
  });

  it('clicking "Start from Template" advances to template picker', () => {
    renderInSession(<OnboardingWizard />, session);
    fireEvent.click(screen.getByText('Start from Template'));
    expect(screen.getByText('Choose a Template')).toBeInTheDocument();
  });

  it('the agent step "Back" button returns to Step 1', () => {
    renderInSession(<OnboardingWizard />, session);
    fireEvent.click(screen.getByText('Set up with your agent'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Welcome to ArchCanvas')).toBeInTheDocument();
  });
});

describe('InitMethodStep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fires onAgentSetup when the agent card is clicked', () => {
    const onAgent = vi.fn();
    renderInSession(<InitMethodStep onExit={vi.fn()} onBlankCanvas={vi.fn()} onAgentSetup={onAgent} onTemplate={vi.fn()} />, session);
    fireEvent.click(screen.getByText('Set up with your agent'));
    expect(onAgent).toHaveBeenCalledTimes(1);
  });

  it('fires onExit when the "open a different project" escape link is clicked', () => {
    const onExit = vi.fn();

    renderInSession(<InitMethodStep onExit={onExit} onBlankCanvas={vi.fn()} onAgentSetup={vi.fn()} onTemplate={vi.fn()} />, session);
    fireEvent.click(screen.getByTestId('onboarding-exit'));

    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
