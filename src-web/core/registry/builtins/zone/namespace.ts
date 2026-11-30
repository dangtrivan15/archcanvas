import type { NodeDef } from '../../../../types/nodeDefSchema';

export const namespaceZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'namespace',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Namespace',
    description: "An isolation unit inside a cluster.",
    icon: 'Layers',
    shape: 'container',
    layer: 'deployment',
  },
  spec: {
    ai: {
      context:
        'Use a namespace zone for an isolation unit inside a cluster, grouping the workloads that share it.',
    },
  },
};
