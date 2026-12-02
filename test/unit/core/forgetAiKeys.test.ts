import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetAiKeys } from '@/core/forgetAiKeys';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('forgetAiKeys', () => {
  it('removes only provider keys', () => {
    localStorage.setItem('archcanvas:key:anthropic', 'a');
    localStorage.setItem('archcanvas:key:openai', 'b');
    localStorage.setItem('archcanvas:panel-layout', '{}');

    forgetAiKeys();

    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem('archcanvas:panel-layout')).toBe('{}');
  });

  it('removes the earlier single-provider key, model and settings fallback', () => {
    localStorage.setItem('archcanvas:apiKey', 'k');
    localStorage.setItem('archcanvas:model', 'm');
    localStorage.setItem('archcanvas:aiSettingsFallback', '{}');
    localStorage.setItem('archcanvas:panel-layout', '{}');
    localStorage.setItem('archcanvas:modelling-note', 'keep');

    forgetAiKeys(localStorage);

    const left = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).sort();
    expect(left).toEqual(['archcanvas:modelling-note', 'archcanvas:panel-layout']);
  });

  it('does nothing without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => forgetAiKeys()).not.toThrow();
  });

  it('never throws when removeItem throws', () => {
    const storage = {
      length: 1,
      key: () => 'archcanvas:key:anthropic',
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(() => forgetAiKeys(storage)).not.toThrow();
  });
});
