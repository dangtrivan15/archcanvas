import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { FrameModel, ZoneLabel } from '@/core/frames/types';

const { models } = vi.hoisted(() => ({ models: new Map<string, FrameModel | undefined>() }));
vi.mock('@/store/frameModel', () => ({ useFrameModel: (id: string) => models.get(id) }));

import { ZoneContextLabel } from '@/components/shared/ZoneContextLabel';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const model = (label?: ZoneLabel): FrameModel =>
  ({ frames: new Map(), order: [], memberOf: new Map(), conflicts: new Set(), ...(label && { label }) });
const shown = () => screen.queryByTestId('zone-context-label');

describe('ZoneContextLabel', () => {
  beforeEach(() => {
    models.clear();
    session.navigation.setState({ currentCanvasId: 'orders' });
  });

  it('in-zone with a trust level', () => {
    models.set('orders', model({ kind: 'in-zone', zoneName: 'Cluster', trust: 'internal' }));
    renderInSession(<ZoneContextLabel />, session);
    expect(shown()!.textContent).toBe('In zone: Cluster · trust: internal');
  });

  it('in-zone without a trust level has no suffix', () => {
    models.set('orders', model({ kind: 'in-zone', zoneName: 'Cluster' }));
    renderInSession(<ZoneContextLabel />, session);
    expect(shown()!.textContent).toBe('In zone: Cluster');
  });

  it('renders nothing without a label or a model', () => {
    models.set('orders', model());
    const a = renderInSession(<ZoneContextLabel />, session);
    expect(a.container).toBeEmptyDOMElement();
    a.unmount();
    models.set('orders', undefined);
    const b = renderInSession(<ZoneContextLabel />, session);
    expect(b.container).toBeEmptyDOMElement();
  });

  it('reads the current canvas', () => {
    models.set('payments', model({ kind: 'in-zone', zoneName: 'Cluster' }));
    renderInSession(<ZoneContextLabel />, session);
    expect(shown()).toBeNull();
  });

  it('uses theme tokens and never animates', () => {
    models.set('orders', model({ kind: 'in-zone', zoneName: 'Cluster' }));
    renderInSession(<ZoneContextLabel />, session);
    expect(shown()!.className).toContain('text-muted-foreground');
    expect(shown()!.className).not.toMatch(/transition|animate/);
  });
});
