import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { NodeIcon } from '@/components/nodes/NodeIcon';

const html = (icon: string | undefined) => render(<NodeIcon icon={icon} fallback="□" />).container;

describe('NodeIcon', () => {
  it('renders a bundled Lucide name as an svg', () => {
    expect(html('Server').querySelector('svg')).not.toBeNull();
  });
  it('renders the local PostgreSQL logo alongside existing named icons', () => {
    const logo = html('PostgreSQL').querySelector('img');
    expect(logo?.getAttribute('src')).toMatch(/postgresql|data:image/);
    expect(html('ArrowRightLeft').querySelector('svg')).not.toBeNull();
  });
  it('renders glyphs as text, including single letters', () => {
    expect(html('⚙').textContent).toBe('⚙');
    expect(html('S').textContent).toBe('S');
  });
  it('renders the fallback for a missing icon or an unbundled name', () => {
    expect(html(undefined).textContent).toBe('□');
    expect(html('box').textContent).toBe('□');
    expect(html('PackageOpen').textContent).toBe('□');
  });
});
