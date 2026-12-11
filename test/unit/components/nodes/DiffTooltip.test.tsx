import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DiffTooltip } from '@/components/nodes/DiffTooltip';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';
import { useDiffStore } from '@/store/diffStore';
import { useNavigationStore } from '@/store/navigationStore';
import type { CanvasDiff } from '@/core/diff/types';

const arrowOf = (text: string) =>
  screen.getAllByText(text)[0].closest('[data-slot="tooltip-content"]')!.querySelector('svg')!;
const classesOf = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

describe('tooltip arrow', () => {
  it('is drawn in the tooltip colour by default', () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>t</TooltipTrigger>
          <TooltipContent>tip text</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    expect(classesOf(arrowOf('tip text'))).toEqual(expect.arrayContaining(['bg-foreground', 'fill-foreground']));
  });

  it('takes its colour from arrowClassName', () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>t</TooltipTrigger>
          <TooltipContent arrowClassName="bg-popover fill-popover">tip text</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );
    const classes = classesOf(arrowOf('tip text'));
    expect(classes).toEqual(expect.arrayContaining(['bg-popover', 'fill-popover']));
    expect(classes).not.toContain('bg-foreground');
    expect(classes).not.toContain('fill-foreground');
  });
});

describe('DiffTooltip', () => {
  beforeEach(() => {
    const canvasId = useNavigationStore.getState().currentCanvasId;
    const diff: CanvasDiff = {
      canvasId,
      nodes: new Map([
        ['api', { nodeId: 'api', status: 'modified', properties: [{ key: 'language', status: 'modified', oldValue: 'Go', newValue: 'Rust' }] }],
      ]),
      edges: new Map(),
      summary: { nodesAdded: 0, nodesRemoved: 0, nodesModified: 1, edgesAdded: 0, edgesRemoved: 0, edgesModified: 0 },
    };
    useDiffStore.setState({ canvasDiffs: new Map([[canvasId, diff]]) });
  });

  it('points at the badge with an arrow in the popover surface, outlined like the tooltip', () => {
    render(
      <TooltipProvider delayDuration={0}>
        <DiffTooltip nodeId="api">
          <button>~ Modified</button>
        </DiffTooltip>
      </TooltipProvider>,
    );
    fireEvent.focus(screen.getByRole('button', { name: '~ Modified' }));

    const content = screen.getAllByText('Changed properties')[0].closest('[data-slot="tooltip-content"]')!;
    expect(classesOf(content)).toEqual(expect.arrayContaining(['bg-popover', 'border-border']));
    const arrow = classesOf(arrowOf('Changed properties'));
    expect(arrow).toEqual(expect.arrayContaining(['bg-popover', 'fill-popover', 'border-border']));
    expect(arrow).not.toContain('bg-foreground');
    expect(arrow).not.toContain('fill-foreground');
  });
});
