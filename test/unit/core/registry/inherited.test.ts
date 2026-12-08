import { describe, it, expect } from 'vitest';
import type { NodeDef } from '@/types';
import { mergeBaseTiers, fallbackBeatsOfficial } from '@/core/registry/inherited';

const def = (version: string, tag = ''): NodeDef =>
  ({
    kind: 'NodeDef',
    apiVersion: 'v1',
    metadata: { name: 'x', namespace: 'n', version, displayName: tag || version, description: '', icon: 'Box', shape: 'rectangle' },
    spec: {},
  }) as NodeDef;
const m = (d: NodeDef) => new Map([['n/x', d]]);
const none = new Map<string, NodeDef>();

describe('fallbackBeatsOfficial', () => {
  it('only when both parse and the fallback is strictly higher', () => {
    expect(fallbackBeatsOfficial(def('1.0.0'), def('1.1.0'))).toBe(true);
    expect(fallbackBeatsOfficial(def('1.1.0'), def('1.1.0'))).toBe(false);
    expect(fallbackBeatsOfficial(def('1.2.0'), def('1.1.0'))).toBe(false);
    expect(fallbackBeatsOfficial(def('next'), def('1.1.0'))).toBe(false);
  });
});

describe('mergeBaseTiers', () => {
  const builtins = m(def('1.1.0', 'builtin'));
  it('drops a base official copy older than the built-in', () => {
    expect(mergeBaseTiers(builtins, { official: m(def('1.0.0')), installed: none, authored: none }).size).toBe(0);
  });
  it('keeps an equal, newer or unparseable official copy', () => {
    for (const v of ['1.1.0', '2.0.0', 'next']) {
      expect(mergeBaseTiers(builtins, { official: m(def(v)), installed: none, authored: none }).get('n/x')?.metadata.version).toBe(v);
    }
  });
  it('keeps an official copy with no built-in of that key', () => {
    expect(mergeBaseTiers(none, { official: m(def('0.1.0')), installed: none, authored: none }).size).toBe(1);
  });
  it('installed and authored defs win outright, even when older, and authored beats installed', () => {
    const r = mergeBaseTiers(builtins, { official: m(def('2.0.0')), installed: m(def('0.1.0', 'installed')), authored: none });
    expect(r.get('n/x')?.metadata.displayName).toBe('installed');
    const r2 = mergeBaseTiers(builtins, { official: none, installed: m(def('0.1.0', 'installed')), authored: m(def('0.0.1', 'authored')) });
    expect(r2.get('n/x')?.metadata.displayName).toBe('authored');
  });
});
