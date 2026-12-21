import { describe, it, expect } from 'vitest';
import { agentSetupPrompt } from '@/core/onboarding/agentPrompt';
import { GUIDE_MARKDOWN } from '@/core/agentGuide';

describe('agentSetupPrompt', () => {
  it('ends with the full format guide', () => {
    const p = agentSetupPrompt('Shop', '/work/shop');
    expect(p.endsWith(GUIDE_MARKDOWN)).toBe(true);
  });

  it('names the project and, when known, its path', () => {
    const p = agentSetupPrompt('Shop', '/work/shop');
    expect(p).toContain('Project: Shop');
    expect(p).toContain('The project is at `/work/shop`.');
  });

  it('leaves the path line out when the path is unknown', () => {
    expect(agentSetupPrompt('Shop', null)).not.toContain('The project is at');
  });

  it('asks to edit an existing main.yaml, write no positions, and validate', () => {
    const p = agentSetupPrompt('Shop', null);
    expect(p).toContain('Edit `archcanvas/main.yaml` if it exists');
    expect(p).toContain('Do not write node positions; keep any that exist.');
    expect(p).toContain('archcanvas validate');
  });

  it('says main.yaml starts with the project marker', () => {
    expect(agentSetupPrompt('Shop', null)).toContain('apiVersion: archcanvas/v1');
  });
});
