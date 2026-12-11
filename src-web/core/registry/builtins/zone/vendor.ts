import type { NodeDef } from '../../../../types/nodeDefSchema';

export const vendorZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'vendor',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Vendor',
    description:
      'Services another company runs for you: SaaS products, third-party APIs and hosted AI providers.',
    icon: 'CloudCog',
    shape: 'container',
    tags: ['vendor', 'saas', 'third-party', 'external'],
  },
  spec: {
    ai: {
      context:
        "Use a vendor zone for services you call but don't run. Put those services inside it. If the project uses trust levels, give it your lowest level, or nest it without a trust level inside your lowest-trust zone (such as internet).",
    },
  },
};
