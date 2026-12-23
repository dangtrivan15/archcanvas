import { describe, it, expect, afterEach } from 'vitest';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { createSession, defaultSession } from '@/session';
import { FileErrorBanner } from '@/components/layout/FileErrorBanner';
import { renderInSession } from '../../../helpers/session';

afterEach(() => {
  cleanup();
  defaultSession().file.setState({ error: null });
});

describe('FileErrorBanner acts on the session in context', () => {
  it('Dismiss clears the provider session error and leaves the default one', () => {
    const a = defaultSession();
    const b = createSession();
    a.file.setState({ error: 'alpha failed' });
    b.file.setState({ error: 'beta failed' });

    renderInSession(<FileErrorBanner />, b);
    expect(screen.getByText('beta failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(b.file.getState().error).toBeNull();
    expect(a.file.getState().error).toBe('alpha failed');
  });
});
