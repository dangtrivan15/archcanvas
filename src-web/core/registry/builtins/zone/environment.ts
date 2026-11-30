import type { NodeDef } from '../../../../types/nodeDefSchema';

export const environmentZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'environment',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Environment',
    description: "A named stage or estate, such as production or a customer's own premises.",
    icon: 'Cloud',
    shape: 'container',
    layer: 'deployment',
  },
  spec: {
    ai: {
      context:
        'Use an environment zone as the outermost boundary for a named stage (for example production, staging, or a customer-hosted estate). Nest regions, networks, or clusters inside it.',
    },
  },
};
