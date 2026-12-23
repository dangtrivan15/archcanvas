import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const S = { width: 140, height: 60 };

beforeEach(() => {
  session.nodeSize.getState().reset();
});

describe('nodeSizeStore', () => {
  it('records sizes per canvas', () => {
    session.nodeSize.getState().record('c', [['a', S]]);
    expect(session.nodeSize.getState().sizes.get('c')!.get('a')).toEqual(S);
  });

  it('recording sizes it already holds notifies nobody', () => {
    session.nodeSize.getState().record('c', [['a', S]]);
    const spy = vi.fn();
    const unsubscribe = session.nodeSize.subscribe(spy);
    session.nodeSize.getState().record('c', [['a', { ...S }]]);
    unsubscribe();
    expect(spy).not.toHaveBeenCalled();
  });

  it('a changed size replaces that canvas map only', () => {
    session.nodeSize.getState().record('c1', [['a', S]]);
    session.nodeSize.getState().record('c2', [['a', S]]);
    const keep = session.nodeSize.getState().sizes.get('c2');
    const before = session.nodeSize.getState().sizes.get('c1');
    session.nodeSize.getState().record('c1', [['a', { width: 200, height: 60 }]]);
    expect(session.nodeSize.getState().sizes.get('c2')).toBe(keep);
    expect(session.nodeSize.getState().sizes.get('c1')).not.toBe(before);
    expect(session.nodeSize.getState().sizes.get('c1')!.get('a')).toEqual({ width: 200, height: 60 });
  });

  it('ignores zero sizes', () => {
    session.nodeSize.getState().record('c', [['a', { width: 0, height: 60 }]]);
    expect(session.nodeSize.getState().sizes.has('c')).toBe(false);
  });

  it('reset empties every canvas', () => {
    session.nodeSize.getState().record('c1', [['a', S]]);
    session.nodeSize.getState().record('c2', [['b', S]]);
    session.nodeSize.getState().reset();
    expect(session.nodeSize.getState().sizes.size).toBe(0);
  });
});
