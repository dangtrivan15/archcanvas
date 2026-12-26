import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { ScrollArea } from '@/components/ui/scroll-area';

describe('ScrollArea', () => {
  it('renders no <style> element: a page with a strict CSP would block it', () => {
    const { container } = render(<ScrollArea>content</ScrollArea>);
    expect(container.querySelector('[data-radix-scroll-area-viewport]')).not.toBeNull();
    expect(container.querySelectorAll('style')).toHaveLength(0);
  });
});
