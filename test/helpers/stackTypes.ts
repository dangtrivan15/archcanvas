import type { NodeDef } from '@/types/nodeDefSchema';
import { createRegistry, type NodeDefRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';

/** A stack type: one box that does the work of several job types. */
export const STACK_TYPE: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'server',
    namespace: 'test-stack',
    version: '1.0.0',
    displayName: 'Test Stack Server',
    description: 'A stack type that implements several job types',
    icon: 'server',
    shape: 'rectangle',
  },
  spec: {
    implements: ['data/database', 'ai/vector-store', 'security/auth-provider'],
    ports: [{ name: 'backup-out', direction: 'outbound', protocol: ['HTTPS'] }],
    ai: { reviewHints: ['Stack hint'] },
  },
};

/** A stack type that implements another stack type. */
export const CHAINED_TYPE: NodeDef = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'replica',
    namespace: 'test-stack',
    version: '1.0.0',
    displayName: 'Test Stack Replica',
    description: 'A stack type that implements another stack type',
    icon: 'server',
    shape: 'rectangle',
  },
  spec: { implements: ['test-stack/server'] },
};

export function stackRegistry(): NodeDefRegistry {
  return createRegistry(
    loadBuiltins(),
    new Map([
      ['test-stack/server', STACK_TYPE],
      ['test-stack/replica', CHAINED_TYPE],
    ]),
  ).registry;
}
