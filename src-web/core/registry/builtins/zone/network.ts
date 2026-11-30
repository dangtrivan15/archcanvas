import type { NodeDef } from '../../../../types/nodeDefSchema';

export const networkZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'network',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Network',
    description: "A network segment or virtual private network.",
    icon: 'Network',
    shape: 'container',
    layer: 'deployment',
  },
  spec: {
    ai: {
      context:
        'Use a network zone for a network segment or virtual private network that bounds connectivity between the zones inside it.',
    },
  },
};
