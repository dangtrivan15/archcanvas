import type { NodeDef } from '../../../../types/nodeDefSchema';

export const cloudAccountZoneDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'cloud-account',
    namespace: 'zone',
    version: '1.0.0',
    displayName: 'Cloud Account',
    description:
      'An account, project or subscription at a cloud provider, such as an AWS account, a Google Cloud project or an Azure subscription.',
    icon: 'Cloud',
    shape: 'container',
    tags: ['cloud', 'account', 'aws', 'gcp', 'azure'],
  },
  spec: {
    ai: {
      context:
        'Use a cloud account zone for an account, project or subscription at a cloud provider. What you run on that provider goes inside it, and those nodes keep their own outline. Nest regions, networks or clusters inside it.',
    },
  },
};
