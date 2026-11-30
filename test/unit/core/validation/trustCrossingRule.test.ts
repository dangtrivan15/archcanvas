import { describe, it, expect } from 'vitest';
import { trustCrossingFindings, TRUST_CROSSING_RULE_ID } from '@/core/validation/trustCrossingRule';
import type { Crossing } from '@/core/overlay/crossings';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildZoneTree } from '@/core/overlay/zones';
import { trustCrossingFindingsResolved } from '@/core/validation/trustCrossingRule';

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

// ---------------------------------------------------------------------------
// trustCrossingFindingsResolved: trust values come from the zone tree.
// ---------------------------------------------------------------------------


async function treeOf() {
  const fs = new InMemoryFileSystem();
  fs.seed({
    '.archcanvas/main.yaml': [
      'apiVersion: v1',
      'project: { name: T }',
      'trustLevels: [low, high]',
      'nodes:',
      '  - { id: out, type: zone/namespace, trust: low, contains: [] }',
      '  - { id: in, type: zone/namespace, trust: high, contains: [] }',
      '  - { id: plain, type: zone/namespace, contains: [] }',
    ].join('\n'),
  });
  const view = await loadResolvedProject(fs, null, new Map());
  return buildZoneTree(buildProjectIndex(view.project), view.project.root.data, view.project.root.filePath).tree;
}

describe('trustCrossingFindingsResolved', () => {
  it.each([
    ['up', 'critical'],
    ['lateral', 'warning'],
    ['unknown', 'warning'],
    ['down', 'info'],
  ] as const)('%s crossing is %s', async (direction, severity) => {
    const [f] = trustCrossingFindingsResolved([crossing(direction)], await treeOf(), '.archcanvas/main.yaml');
    expect(f.severity).toBe(severity);
    expect(f.ruleId).toBe(TRUST_CROSSING_RULE_ID);
  });

  it('reports nothing for an enforced crossing', async () => {
    expect(trustCrossingFindingsResolved([crossing('up', true)], await treeOf(), 'f')).toEqual([]);
  });

  it('takes trust values from the tree, falls back to the root file, and has no deployment', async () => {
    const [f] = trustCrossingFindingsResolved([crossing('up')], await treeOf(), '.archcanvas/main.yaml');
    expect(f).toMatchObject({
      file: '.archcanvas/main.yaml',
      edgeKey: 'main:a→main:b',
      address: 'main:a',
      source: 'builtin-rule',
      canvasId: 'main',
      message: 'main:a → main:b crosses from out (low) into in (high) with no enforcement',
    });
    expect(f).not.toHaveProperty('deployment');
    expect(f.suggestion).toMatch(/enforcedBy/);
    expect(f.suggestion).not.toMatch(/crossings\[\]/);
  });

  it('prefers the file of the canvas the edge sits on', async () => {
    const [f] = trustCrossingFindingsResolved([{ ...crossing('up'), file: '.archcanvas/svc.yaml' }], await treeOf(), '.archcanvas/main.yaml');
    expect(f.file).toBe('.archcanvas/svc.yaml');
  });

  it('names an unassigned side and a trust-less zone by path', async () => {
    const tree = await treeOf();
    const [a] = trustCrossingFindingsResolved([{ ...crossing('unknown'), toTrustZone: undefined }], tree, 'f');
    expect(a.message).toContain('into an unassigned zone');
    const [b] = trustCrossingFindingsResolved([{ ...crossing('unknown'), toTrustZone: 'plain' }], tree, 'f');
    expect(b.message).toContain('into plain with');
  });

  it('keeps ports in the edge key', async () => {
    const [f] = trustCrossingFindingsResolved([{ ...crossing('up'), fromPort: 'p' }], await treeOf(), 'f');
    expect(f.edgeKey).toBe('main:a#p→main:b');
  });
});
