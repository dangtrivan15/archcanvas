import { describe, it, expect } from 'vitest';
import { builtinNodeDefs, loadBuiltins } from '@/core/registry/loader';
import { compareSemVer } from '@/core/registry/version';
import { createRegistry } from '@/core/registry/core';

const ROLE_OUTLINES = ['rectangle', 'cylinder', 'pipe', 'stadium', 'container'];

const byKey = (key: string) => {
  const def = builtinNodeDefs.find((d) => `${d.metadata.namespace}/${d.metadata.name}` === key);
  if (!def) throw new Error(`no built-in ${key}`);
  return def;
};

describe('shape vocabulary', () => {
  it.each(
    builtinNodeDefs.map((d) => [`${d.metadata.namespace}/${d.metadata.name}`, d.metadata.shape]),
  )('%s uses a role outline', (_key, shape) => {
    expect(ROLE_OUTLINES).toContain(shape);
  });

  const VERSION_BEFORE: Record<string, string> = {
    'ai/agent': '1.0.0',
    'ai/llm-provider': '1.0.0',
    'ai/rag-pipeline': '1.0.0',
    'client/cli': '1.0.0',
    'client/mobile-app': '1.0.0',
    'client/web-app': '1.0.0',
    'compute/cron-job': '1.0.0',
    'compute/function': '1.1.0',
    'compute/worker': '1.0.0',
    'integration/etl-pipeline': '1.0.0',
    'integration/third-party-api': '1.0.0',
    'messaging/stream-processor': '1.0.0',
    'observability/monitoring': '1.0.0',
    'security/auth-provider': '1.1.0',
    'observability/logging': '1.0.0',
    'messaging/message-queue': '1.0.0',
    'messaging/event-bus': '1.0.0',
    'messaging/notification': '1.0.0',
    'network/cdn': '1.0.0',
    'integration/webhook': '1.0.0',
    'zone/environment': '1.0.0',
  };

  it.each(Object.entries(VERSION_BEFORE))('%s is newer than %s', (key, before) => {
    expect(compareSemVer(byKey(key).metadata.version, before)).toBeGreaterThan(0);
  });

  it('a stale official copy of a re-mapped type loses to the built-in', () => {
    const builtin = byKey('messaging/message-queue');
    const official = new Map([
      [
        'messaging/message-queue',
        { ...builtin, metadata: { ...builtin.metadata, version: '1.0.0', shape: 'parallelogram' } },
      ],
    ]);
    const { registry } = createRegistry(loadBuiltins(), new Map(), null, official as never);
    expect(registry.resolve('messaging/message-queue')!.metadata.shape).toBe('pipe');
  });
});
