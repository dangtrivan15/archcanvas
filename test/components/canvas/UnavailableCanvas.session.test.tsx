import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { UnavailableCanvas } from '@/components/canvas/UnavailableCanvas';
import { createSession, defaultSession } from '@/session';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { renderInSession } from '../../helpers/session';

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: Record<string, unknown>) => {
      const { initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
      return <div {...rest}>{children as React.ReactNode}</div>;
    },
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => false,
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const yamlOf = (d: Record<string, unknown>) => serializeCanvas(d as any);

describe('UnavailableCanvas acts on the session in context', () => {
  it('Go to parent moves the provider session, not the default one', async () => {
    const a = defaultSession();
    const b = createSession();
    const fs = new InMemoryFileSystem('Test');
    fs.seed({
      'archcanvas/main.yaml': yamlOf({
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [{ id: 'cache', ref: 'cache.yaml' }],
      }),
    });
    await b.file.getState().openProject(memorySource(fs));
    b.navigation.setState({ currentCanvasId: 'cache' });
    a.navigation.setState({ currentCanvasId: 'cache' });

    renderInSession(<UnavailableCanvas />, b);
    fireEvent.click(screen.getByRole('button', { name: 'Go to parent' }));

    expect(b.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(a.navigation.getState().currentCanvasId).toBe('cache');
  });
});
