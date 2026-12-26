import { describe, it, expect, vi, afterEach } from 'vitest';

/** The package's strict-CSP promise: the box never calls `Function` or `eval`, so a host needs no 'unsafe-eval'. */
describe('zod in the package', () => {
  const RealFunction = globalThis.Function;
  afterEach(() => {
    globalThis.Function = RealFunction;
  });

  async function functionCalls(entry: () => Promise<unknown>): Promise<number> {
    vi.resetModules();
    let calls = 0;
    globalThis.Function = new Proxy(RealFunction, {
      construct(target, args, newTarget) {
        calls++;
        return Reflect.construct(target, args, newTarget);
      },
      apply(target, self, args) {
        calls++;
        return Reflect.apply(target, self, args);
      },
    });
    await entry();
    const { parseCanvas } = await import('@/storage/yamlCodec');
    parseCanvas('nodes:\n  - id: a\n    type: compute/service\n');
    return calls;
  }

  it('control: without the entry, zod probes and compiles with Function', async () => {
    expect(await functionCalls(async () => {})).toBeGreaterThan(0);
  });

  it('after the package entry, importing it and parsing a canvas call Function never', async () => {
    expect(await functionCalls(() => import('@/embed'))).toBe(0);
  });
});
