import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';

// Menus, popovers and tooltips appear instantly. A leftover enter/exit base class such as
// `opacity-0` would hide the overlay outright, and Playwright's toBeVisible() treats opacity 0 as visible.
const FORBIDDEN = ['opacity-0', 'scale-95', 'animate-in', 'animate-out', 'transition-[opacity,transform]'];

function expectInstant(el: Element | null) {
  expect(el).not.toBeNull();
  const classes = (el as HTMLElement).className.split(/\s+/);
  for (const c of FORBIDDEN) expect(classes).not.toContain(c);
}

describe('overlays anchored to a trigger', () => {
  it('popover content has no enter/exit classes', () => {
    render(
      <Popover open>
        <PopoverTrigger>t</PopoverTrigger>
        <PopoverContent>popover body</PopoverContent>
      </Popover>,
    );
    expectInstant(screen.getByText('popover body').closest('[data-slot="popover-content"]'));
  });

  it('dropdown menu content has no enter/exit classes', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>t</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>menu item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    expectInstant(screen.getByText('menu item').closest('[data-slot="dropdown-menu-content"]'));
  });

  it('tooltip content has no enter/exit classes', () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>t</TooltipTrigger>
          <TooltipContent>tip text</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    expectInstant(screen.getAllByText('tip text')[0].closest('[data-slot="tooltip-content"]'));
  });
});
