import type { NodeDef } from '../../../../types/nodeDefSchema';

export const databaseDef: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'database',
    namespace: 'data',
    version: '2.0.0',
    displayName: 'Database',
    description:
      'Relational or document database for persistent structured data storage.',
    icon: 'Database',
    tags: ['storage', 'persistence'],
    shape: 'cylinder',
  },
  spec: {
    args: [],
    ports: [
      {
        name: 'query-in',
        direction: 'inbound',
        protocol: ['SQL', 'NoSQL'],
        description:
          'Accepts query traffic from application services.',
      },
    ],
    ai: {
      context:
        'Persistent data store. Consider connection pooling, failover strategy, and backup policy when reviewing.',
      reviewHints: [
        'Verify that backups can be restored.',
        'Ensure connection limits are sized for expected concurrency.',
      ],
    },
  },
};
