import { describe, expect, it } from 'vitest';
import config from '../../../vite.config.lib';

describe('vite.config.lib', () => {
  it('exposes no environment variable to the public bundle (P6b-R9)', () => {
    expect((config as { envPrefix?: string }).envPrefix).toBe('ARCHCANVAS_LIB_EXPOSES_NO_ENV_');
  });
  it('replaces process.env.NODE_ENV, which bundled deps read on import', () => {
    expect((config as { define?: Record<string, string> }).define).toEqual({ 'process.env.NODE_ENV': '"production"' });
  });
});
