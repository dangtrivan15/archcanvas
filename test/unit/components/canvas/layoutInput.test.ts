import { describe, it, expect } from 'vitest';
import { buildLayoutInput } from '@/components/canvas/layoutInput';
import { placeUnpositioned } from '@/core/layout/placement';
import type { Canvas } from '@/types';

const canvas: Canvas = {
  nodes: [
    { id: 'a', type: 'compute/service' },
    { id: 'b', type: 'compute/service' },
  ],
  edges: [
    { from: { node: 'a' }, to: { node: 'b' } },
    { from: { node: 'a' }, to: { node: 'gone' } },
    { from: { node: 'missing' }, to: { node: 'b' } },
  ],
} as Canvas;

describe('buildLayoutInput', () => {
  it('drops edges whose endpoint is not a node of the canvas', () => {
    const input = buildLayoutInput(canvas, '__root__', [{}], []);
    expect(input.canvas.edges).toEqual([{ from: { node: 'a' }, to: { node: 'b' } }]);
  });

  it('keeps edges to nodes the canvas holds, including collapsed cross-scope ones', () => {
    const withRef = {
      nodes: [{ id: 'a', type: 'compute/service' }, { id: 'sub', ref: 'sub' }],
      edges: [{ from: { node: 'a' }, to: { node: '@sub/inner' } }],
    } as Canvas;
    const input = buildLayoutInput(withRef, '__root__', [{}], []);
    expect(input.canvas.edges).toHaveLength(1);
    expect(input.canvas.edges![0].to.node).toBe('sub');
  });

  it('places a canvas with a dangling edge through ELK instead of rejecting', async () => {
    const input = buildLayoutInput(canvas, '__root__', [{}], []);
    const positions = await placeUnpositioned(input);
    expect([...positions.keys()].sort()).toEqual(['a', 'b']);
  });
});
