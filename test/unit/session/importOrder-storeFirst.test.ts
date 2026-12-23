import { describe, it, expect } from 'vitest';
// The order of these two imports is the test: a store module loads before the session modules.
import { useToolStore } from '@/store/toolStore';
import { createSession } from '@/session';

describe('module order: store first', () => {
  it('the store hook and createSession both work', () => {
    expect(useToolStore.getState().mode).toBe('select');
    expect(createSession().tool).toBeDefined();
  });
});
