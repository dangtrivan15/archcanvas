import { describe, it, expect } from 'vitest';
// The order of these two imports is the test: the session modules load before any store module.
import { createSession } from '@/session';
import { useToolStore } from '@/store/toolStore';

describe('module order: session first', () => {
  it('the store hook and createSession both work', () => {
    expect(useToolStore.getState().mode).toBe('select');
    expect(createSession().tool).toBeDefined();
  });
});
