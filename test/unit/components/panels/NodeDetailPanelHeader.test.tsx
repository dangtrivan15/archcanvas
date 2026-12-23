import { describe, it, expect, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import type { Canvas, InlineNode } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { NodeDetailPanel } from '@/components/panels/NodeDetailPanel';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const node = { id: 'web', type: 'client/web-app', displayName: 'Storefront Web' } as InlineNode;
const defWithIcon = (icon: string) =>
  ({ metadata: { displayName: 'Web Application', icon }, spec: { args: [] } }) as unknown as NodeDef;

function header(): HTMLElement {
  return screen.getByText('Storefront Web').closest('h3')!;
}

describe('NodeDetailPanel header icon', () => {
  beforeEach(() => {
    const root = { filePath: 'archcanvas/main.yaml', data: { nodes: [node] } as unknown as Canvas };
    session.file.setState({
      project: {
        root,
        canvases: new Map([[ROOT_CANVAS_KEY, root]]),
        byFile: new Map([[root.filePath, root]]),
        errors: [],
      } as never,
      dirtyCanvases: new Set(),
    });
    session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
  });

  it('renders a bundled Lucide icon as an icon, not its name', () => {
    renderInSession(<NodeDetailPanel node={node} nodeDef={defWithIcon('Monitor')} canvasId={ROOT_CANVAS_KEY} />, session);
    expect(header().textContent).toBe('Storefront Web');
    expect(header().querySelector('svg')).not.toBeNull();
  });

  it('renders a glyph icon as the glyph', () => {
    renderInSession(<NodeDetailPanel node={node} nodeDef={defWithIcon('🛒')} canvasId={ROOT_CANVAS_KEY} />, session);
    expect(header().textContent).toBe('🛒Storefront Web');
  });

  it('never prints the name of an icon this build does not bundle', () => {
    renderInSession(<NodeDetailPanel node={node} nodeDef={defWithIcon('box')} canvasId={ROOT_CANVAS_KEY} />, session);
    expect(header().textContent).toBe('□Storefront Web');
  });
});
