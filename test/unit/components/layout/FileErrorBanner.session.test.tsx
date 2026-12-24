import { describe, it, expect, afterEach } from 'vitest';
import { screen, fireEvent, cleanup } from '@testing-library/react';
import { FileErrorBanner } from '@/components/layout/FileErrorBanner';
import { createTestSession, renderInSession } from '../../../helpers/session';

afterEach(cleanup);

describe('FileErrorBanner acts on the session in context', () => {
  it('Dismiss clears the provider session error and leaves the other one', () => {
    const a = createTestSession();
    const b = createTestSession();
    a.file.setState({ error: 'alpha failed' });
    b.file.setState({ error: 'beta failed' });

    renderInSession(<FileErrorBanner />, b);
    expect(screen.getByText('beta failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(b.file.getState().error).toBeNull();
    expect(a.file.getState().error).toBe('alpha failed');
  });
});
