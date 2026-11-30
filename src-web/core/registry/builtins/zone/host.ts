import type { NodeDef } from '../../../../types/nodeDefSchema';

export const hostZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'host',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Host',
    description: "A single machine or virtual machine.",
    icon: 'Server',
    shape: 'container',
    layer: 'deployment',
  },
  spec: {
    ai: {
      context:
        'Use a host zone for a single machine or virtual machine that runs one or more workloads directly.',
    },
  },
};
