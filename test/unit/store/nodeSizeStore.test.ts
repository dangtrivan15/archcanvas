import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useNodeSizeStore } from '@/store/nodeSizeStore';

const S = { width: 140, height: 60 };

beforeEach(() => {
  useNodeSizeStore.getState().reset();
});

describe('nodeSizeStore', () => {
  it('records sizes per canvas', () => {
    useNodeSizeStore.getState().record('c', [['a', S]]);
    expect(useNodeSizeStore.getState().sizes.get('c')!.get('a')).toEqual(S);
  });

  it('recording sizes it already holds notifies nobody', () => {
    useNodeSizeStore.getState().record('c', [['a', S]]);
    const spy = vi.fn();
    const unsubscribe = useNodeSizeStore.subscribe(spy);
    useNodeSizeStore.getState().record('c', [['a', { ...S }]]);
    unsubscribe();
    expect(spy).not.toHaveBeenCalled();
  });

  it('a changed size replaces that canvas map only', () => {
    useNodeSizeStore.getState().record('c1', [['a', S]]);
    useNodeSizeStore.getState().record('c2', [['a', S]]);
    const keep = useNodeSizeStore.getState().sizes.get('c2');
    const before = useNodeSizeStore.getState().sizes.get('c1');
    useNodeSizeStore.getState().record('c1', [['a', { width: 200, height: 60 }]]);
    expect(useNodeSizeStore.getState().sizes.get('c2')).toBe(keep);
    expect(useNodeSizeStore.getState().sizes.get('c1')).not.toBe(before);
    expect(useNodeSizeStore.getState().sizes.get('c1')!.get('a')).toEqual({ width: 200, height: 60 });
  });

  it('ignores zero sizes', () => {
    useNodeSizeStore.getState().record('c', [['a', { width: 0, height: 60 }]]);
    expect(useNodeSizeStore.getState().sizes.has('c')).toBe(false);
  });

  it('reset empties every canvas', () => {
    useNodeSizeStore.getState().record('c1', [['a', S]]);
    useNodeSizeStore.getState().record('c2', [['b', S]]);
    useNodeSizeStore.getState().reset();
    expect(useNodeSizeStore.getState().sizes.size).toBe(0);
  });
});
