import { screen, fireEvent, waitFor } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AgentSetupStep } from '@/components/onboarding/AgentSetupStep';
import { agentSetupPrompt } from '@/core/onboarding/agentPrompt';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

describe('AgentSetupStep', () => {
  let fs: InMemoryFileSystem;

  beforeEach(() => {
    fs = new InMemoryFileSystem('Shop');
    session.file.setState({ fs, status: 'needs_onboarding' });
  });

  afterEach(() => {
    setClipboard(undefined);
  });

  it('shows the prompt for the open project', () => {
    renderInSession(<AgentSetupStep onBack={vi.fn()} onOpen={vi.fn()} />, session);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.value).toContain(`Project: ${fs.getName()}`);
    expect(box.value).toContain('ArchCanvas format guide');
  });

  it('copies the prompt and says Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    renderInSession(<AgentSetupStep onBack={vi.fn()} onOpen={vi.fn()} />, session);

    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
    expect(writeText).toHaveBeenCalledWith(agentSetupPrompt(fs.getName(), fs.getPath()));
  });

  it('falls back when the clipboard rejects', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    renderInSession(<AgentSetupStep onBack={vi.fn()} onOpen={vi.fn()} />, session);

    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Select the text and copy it' })).toBeInTheDocument(),
    );
  });

  it('falls back when there is no clipboard', async () => {
    setClipboard(undefined);
    renderInSession(<AgentSetupStep onBack={vi.fn()} onOpen={vi.fn()} />, session);

    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Select the text and copy it' })).toBeInTheDocument(),
    );
  });

  it('Back and Open canvas call their handlers', () => {
    const onBack = vi.fn();
    const onOpen = vi.fn();
    renderInSession(<AgentSetupStep onBack={onBack} onOpen={onOpen} />, session);

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open canvas' }));

    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
