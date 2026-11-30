import { describe, it, expect } from 'vitest';
import { parse } from 'yaml';
import { Deployment, Zone, CrossingNote, SUPPORTED_DEPLOYMENT_VERSIONS } from '@/types/deploymentSchema';

const CLUSTER = `
kind: Deployment
apiVersion: v1
description: Multi-tenant cluster
trustLevels: [tenant, platform]
default: platform
zones:
  - id: cluster
    type: zone/cluster
    zones:
      - id: platform
        type: zone/namespace
        trust: platform
        place: [main:api, main:object-store]
      - id: tenant
        type: zone/namespace
        trust: tenant
        enforcedBy:
          - kind: network-policy
            description: Tenant namespaces accept traffic only from the platform namespace
            decision: docs/adr/0003-tenant-isolation.md
        place: [main:agent-runtime]
crossings:
  - edge: { from: main:agent-runtime, to: main:object-store }
    enforcedBy:
      - kind: presigned-url
        decision: docs/adr/0004-artifact-access.md
`;

describe('Deployment schema', () => {
  it("parses the spec's cluster example", () => {
    const r = Deployment.safeParse(parse(CLUSTER));
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.zones[0].zones?.[1].enforcedBy?.[0].kind).toBe('network-policy');
      expect(r.data.crossings?.[0].edge.from).toBe('main:agent-runtime');
    }
  });

  it('defaults zones to []', () => {
    const r = Deployment.parse({ kind: 'Deployment', apiVersion: 'v1' });
    expect(r.zones).toEqual([]);
  });

  it('nested zones three deep', () => {
    const r = Deployment.parse({
      kind: 'Deployment',
      apiVersion: 'v1',
      zones: [{ id: 'a', zones: [{ id: 'b', zones: [{ id: 'c' }] }] }],
    });
    expect(r.zones[0].zones?.[0].zones?.[0].id).toBe('c');
  });

  it('keeps unknown keys on zones and crossing notes', () => {
    const z = Zone.parse({ id: 'a', extra: 1 }) as unknown as Record<string, unknown>;
    expect(z.extra).toBe(1);
    const c = CrossingNote.parse({ edge: { from: 'a', to: 'b' }, enforcedBy: [], extra: 2 }) as Record<string, unknown>;
    expect(c.extra).toBe(2);
  });

  it('parses zones[].decision and acceptsFrom', () => {
    const z = Zone.parse({ id: 'a', decision: 'docs/adr/1.md', acceptsFrom: ['b'] });
    expect(z.decision).toBe('docs/adr/1.md');
    expect(z.acceptsFrom).toEqual(['b']);
  });

  it('requires kind Deployment', () => {
    expect(Deployment.safeParse({ kind: 'Canvas', apiVersion: 'v1' }).success).toBe(false);
    expect(Deployment.safeParse({ apiVersion: 'v1' }).success).toBe(false);
  });

  it('requires apiVersion; supports v1', () => {
    expect(Deployment.safeParse({ kind: 'Deployment' }).success).toBe(false);
    expect(SUPPORTED_DEPLOYMENT_VERSIONS).toEqual(['v1']);
  });
});
