import type { NodeDef } from '../../../../types/nodeDefSchema';

export const clusterZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'cluster',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Cluster',
    description: "An orchestrated compute cluster.",
    icon: 'Boxes',
    shape: 'container',
    layer: 'deployment',
  },
  spec: {
    ai: {
      context:
        'Use a cluster zone for an orchestrated compute cluster that hosts workloads. Nest namespaces or hosts inside it.',
    },
  },
};
