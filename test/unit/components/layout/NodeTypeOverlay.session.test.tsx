import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, cleanup } from '@testing-library/react';
import { createSession, defaultSession, type Session } from '@/session';
import { NodeTypeOverlay } from '@/components/layout/NodeTypeOverlay';
import { createNodeFromType } from '@/lib/createNodeFromType';
import { renderInSession } from '../../../helpers/session';

vi.mock('@/lib/createNodeFromType', () => ({ createNodeFromType: vi.fn() }));

describe('NodeTypeOverlay acts on the session in context', () => {
  let a: Session;
  let b: Session;

  beforeEach(async () => {
    a = defaultSession();
    b = createSession();
    a.navigation.setState({ currentCanvasId: 'alpha-canvas' } as never);
    b.navigation.setState({ currentCanvasId: 'beta-canvas' } as never);
    vi.mocked(createNodeFromType).mockClear();
    await b.types.getState().initialize();
  });
  afterEach(() => {
    cleanup();
    a.navigation.setState({ currentCanvasId: '__root__' } as never);
  });

  it('a click creates the node in the provider session on its current canvas', async () => {
    renderInSession(<NodeTypeOverlay visible pinned={false} onPin={vi.fn()} />, b);
    const item = screen.getAllByTestId('node-type-item')[0];
    await act(async () => { fireEvent.click(item); });
    const call = vi.mocked(createNodeFromType).mock.calls[0];
    expect(call[0]).toBe(b);
    expect(call[1]).toBe('beta-canvas');
  });
});
