import { describe, it, expect } from 'vitest';
import { trustCrossingFindings, TRUST_CROSSING_RULE_ID } from '@/core/validation/trustCrossingRule';
import type { Crossing } from '@/core/overlay/crossings';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';

const deployment: LoadedDeployment = {
  name: 'prod',
  filePath: '.archcanvas/deployments/prod.yaml',
  data: Deployment.parse({
    kind: 'Deployment',
    apiVersion: 'v1',
    trustLevels: ['low', 'high'],
    zones: [
      { id: 'out', trust: 'low' },
      { id: 'in', trust: 'high' },
    ],
  }),
};

const crossing = (direction: Crossing['direction'], enforced = false): Crossing => ({
  canvas: 'main',
  from: 'main:a',
  to: 'main:b',
  fromZone: 'out',
  toZone: 'in',
  fromTrustZone: 'out',
  toTrustZone: 'in',
  direction,
  enforcedBy: enforced ? [{ source: 'crossing', kind: 'waf' }] : [],
  enforced,
});

describe('trustCrossingFindings', () => {
  it.each([
    ['up', 'critical'],
    ['lateral', 'warning'],
    ['unknown', 'warning'],
    ['down', 'info'],
  ] as const)('%s crossing is %s', (direction, severity) => {
    const [f] = trustCrossingFindings(deployment, [crossing(direction)]);
    expect(f.severity).toBe(severity);
    expect(f.ruleId).toBe(TRUST_CROSSING_RULE_ID);
  });

  it('reports nothing for an enforced crossing', () => {
    expect(trustCrossingFindings(deployment, [crossing('up', true)])).toEqual([]);
  });

  it('fills deployment, edgeKey, address, source, message and suggestion', () => {
    const [f] = trustCrossingFindings(deployment, [crossing('up')]);
    expect(f).toMatchObject({
      deployment: 'prod',
      file: '.archcanvas/deployments/prod.yaml',
      edgeKey: 'main:a→main:b',
      address: 'main:a',
      source: 'builtin-rule',
      canvasId: 'main',
      message: 'main:a → main:b crosses from out (low) into in (high) with no enforcement',
    });
    expect(f.suggestion).toMatch(/enforcedBy/);
  });

  it('names an unassigned side', () => {
    const c = { ...crossing('unknown'), toTrustZone: undefined };
    const [f] = trustCrossingFindings(deployment, [c]);
    expect(f.message).toContain('into an unassigned zone');
  });

  it('keeps ports in the edge key', () => {
    const [f] = trustCrossingFindings(deployment, [{ ...crossing('up'), fromPort: 'p' }]);
    expect(f.edgeKey).toBe('main:a#p→main:b');
  });
});
