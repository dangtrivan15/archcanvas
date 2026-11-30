import { describe, it, expect } from 'vitest';
import { integrityFinding } from '@/core/validation';

describe('integrityFinding', () => {
  it('builds a finding with a humanized title', () => {
    const f = integrityFinding('placement-conflict', 'error', 'm', { deployment: 'd' });
    expect(f).toMatchObject({
      ruleId: 'placement-conflict',
      title: 'Placement conflict',
      severity: 'error',
      message: 'm',
      source: 'integrity',
      canvasId: '__root__',
      deployment: 'd',
    });
  });

  it('passes location fields through and honours an explicit canvasId', () => {
    const f = integrityFinding('coderef-missing', 'warning', 'm', {
      canvasId: 'sub', nodeId: 'n', file: 'a/b.yaml', address: 'x/y', edgeKey: 'a→b', suggestion: 's',
    });
    expect(f).toMatchObject({ canvasId: 'sub', nodeId: 'n', file: 'a/b.yaml', address: 'x/y', edgeKey: 'a→b', suggestion: 's' });
  });
});
