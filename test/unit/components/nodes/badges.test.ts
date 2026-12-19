import { describe, it, expect } from 'vitest';
import { badgeKindAt } from '@/components/nodes/badges';

describe('badgeKindAt', () => {
  const strip = () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <span class="arch-node-header-name">Orders</span>
      <button data-badge="notes"><svg><path></path></svg></button>
      <button data-badge="codeRefs"></button>
      <button data-badge="children">4</button>
      <button data-badge="other"></button>`;
    return root;
  };

  it('reads the kind of the icon the click landed on, also from inside it', () => {
    const root = strip();
    expect(badgeKindAt(root.querySelector('path'))).toBe('notes');
    expect(badgeKindAt(root.querySelector('[data-badge="codeRefs"]'))).toBe('codeRefs');
    expect(badgeKindAt(root.querySelector('[data-badge="children"]'))).toBe('children');
  });

  it('is null off the icons, for an unknown kind, and for a target that is not an element', () => {
    const root = strip();
    expect(badgeKindAt(root.querySelector('.arch-node-header-name'))).toBeNull();
    expect(badgeKindAt(root.querySelector('[data-badge="other"]'))).toBeNull();
    expect(badgeKindAt(null)).toBeNull();
    expect(badgeKindAt(new EventTarget())).toBeNull();
  });
});
