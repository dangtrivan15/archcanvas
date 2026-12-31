import { describe, expect, it } from 'vitest';
import { outlineInset } from '@/components/nodes/jobOutline';

describe('job band handle insets', () => {
  it('uses straight sides on a cylinder and the slope at each height on a polygon', () => {
    for (const right of [false, true]) {
      expect(outlineInset('cylinder', 160, 120, 90, right)).toBe(0);
      expect(outlineInset('hexagon', 160, 120, 90, right)).toBe(10.5);
      expect(outlineInset('diamond', 160, 120, 90, right)).toBe(40);
      expect(outlineInset('diamond', 160, 120, 60, right)).toBe(0);
    }
  });
  it('accounts for asymmetric edges and arcs', () => {
    expect(outlineInset('arrow-right', 160, 120, 90, true)).toBe(20);
    expect(outlineInset('arrow-right', 160, 120, 90, false)).toBe(0);
    expect(outlineInset('cloud', 160, 120, 110, false)).toBe(20);
    expect(outlineInset('stadium', 160, 120, 60, true)).toBe(0);
  });
});
