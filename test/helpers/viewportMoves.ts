import { useMemo } from 'react';

/**
 * Every viewport move made through the instance `useReactFlow` returns, in order, once `logViewportMoves` stands in
 * for `@xyflow/react`. The canvas's own fits and what reaches the canvas through `session.view` both go through it.
 */
export const moves: string[] = [];

/**
 * `@xyflow/react` with `useReactFlow`'s `fitView` and `setViewport` logged to `moves`, each still calling through.
 * For a test file's `vi.mock('@xyflow/react', async (importOriginal) => …)`.
 */
export function logViewportMoves(real: typeof import('@xyflow/react')): typeof import('@xyflow/react') {
  return {
    ...real,
    useReactFlow: (() => {
      const rf = real.useReactFlow();
      return useMemo(
        () => ({
          ...rf,
          fitView: (o?: { nodes?: { id: string }[]; padding?: unknown }) => {
            moves.push(`fitView nodes=${o?.nodes ? o.nodes.map((n) => n.id).join(',') : 'ALL'} padding=${JSON.stringify(o?.padding)}`);
            return rf.fitView(o as never);
          },
          setViewport: (v: unknown, o?: unknown) => {
            moves.push(`setViewport ${JSON.stringify(v)}`);
            return rf.setViewport(v as never, o as never);
          },
        }),
        [rf],
      );
    }) as typeof real.useReactFlow,
  };
}
