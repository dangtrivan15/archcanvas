import type { NodeDef } from '../../../../types/nodeDefSchema';

export const regionZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'region',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Region',
    description: "A geographic or provider region.",
    icon: 'Globe',
    shape: 'container',
    layer: 'deployment',
  },
  spec: {
    ai: {
      context:
        'Use a region zone to say which geographic or provider region a group of zones or workloads runs in. Typically nested inside an environment.',
    },
  },
};
