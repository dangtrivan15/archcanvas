import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FrameNodeData } from '@/components/canvas/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { InlineNode } from '@/types/schema';
import { FRAME_RADIUS, FRAME_LABEL_BAND } from '@/core/frames/geometry';
import { environmentZoneDef } from '@/core/registry/builtins/zone/environment';
import { vendorZoneDef } from '@/core/registry/builtins/zone/vendor';
import { cloudAccountZoneDef } from '@/core/registry/builtins/zone/cloudAccount';

vi.mock('@xyflow/react', () => ({
  Handle: ({ type, position, id, title }: { type: string; position: string; id?: string; title?: string }) => (
    <div
      data-testid={`handle-${type}`}
      data-handle-type={type}
      data-handle-position={position}
      data-handle-id={id}
      data-handle-title={title}
    />
  ),
  Position: { Left: 'left', Right: 'right' },
}));

const selected = new Set<string>();
vi.mock('@/store/canvasStore', () => {
  const state = {
    get selectedNodeIds() { return selected; },
  };
  const hook = (selector?: (s: typeof state) => any) => (selector ? selector(state) : state);
  hook.getState = () => state;
  return { useCanvasStore: hook };
});

const walkFocus: { focus: { canvasId: string; id: string } | null } = { focus: null };
vi.mock('@/store/diffStore', () => {
  const hook = (selector: (s: { walkFocus: { canvasId: string; id: string } | null }) => unknown) => selector({ walkFocus: walkFocus.focus });
  return { useDiffStore: hook };
});
const shown = { canvasId: '__root__' };
vi.mock('@/store/navigationStore', () => {
  const hook = (selector: (s: { currentCanvasId: string }) => unknown) => selector({ currentCanvasId: shown.canvasId });
  return { useNavigationStore: hook };
});

import { ZoneFrameRenderer } from '@/components/nodes/ZoneFrameRenderer';

// Vitest compiles imported CSS to an empty module (css.include: [] by default), so the rules are read as text, as motion.test.ts:44 reads index.css.
const CSS = readFileSync(resolve(__dirname, '../../../../src-web/components/nodes/zoneFrame.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (sel: string) => CSS.match(new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
function zone(frame: Partial<FrameNodeData> = {}, nodeDef: NodeDef = environmentZoneDef, node: Partial<InlineNode> = {}) {
  const data = { node: { id: 'prod', type: 'zone/environment', displayName: 'Production', ...node }, nodeDef, isRef: false,
    frame: { setsTrust: false, width: 300, height: 200, ...frame } };
  return render(<ZoneFrameRenderer {...({ data } as unknown as Parameters<typeof ZoneFrameRenderer>[0])} />).container.firstElementChild as HTMLElement;
}
beforeEach(() => { selected.clear(); walkFocus.focus = null; shown.canvasId = '__root__'; });

describe('ZoneFrameRenderer', () => {
  it("adds diff-walk-focus to the zone walkFocus names, and only while walkFocus's canvas is the one shown", () => {
    walkFocus.focus = { canvasId: 'orders', id: 'prod' };
    expect(zone().classList.contains('diff-walk-focus')).toBe(false);
    shown.canvasId = 'orders';
    expect(zone().classList.contains('diff-walk-focus')).toBe(true);
    expect(zone({}, environmentZoneDef, { id: 'staging' }).classList.contains('diff-walk-focus')).toBe(false);
  });
  it('draws a zone that sets trust with the heavy line, any other zone with the thin one', () => {
    expect(zone({ setsTrust: true, trust: 'internal' }).className).toBe('zone-frame zone-frame-trust');
    expect(zone().className).toBe('zone-frame zone-frame-group');
  });
  it('is exactly width × height, with the frame radius and the label band', () => {
    const root = zone({ width: 320, height: 180 });
    expect([root.style.width, root.style.height, root.style.borderRadius]).toEqual(['320px', '180px', `${FRAME_RADIUS}px`]);
    expect(root.querySelector<HTMLElement>('.zone-frame-label')!.style.height).toBe(`${FRAME_LABEL_BAND}px`);
  });
  it('labels the zone with its display name, else its id', () => {
    expect(zone().querySelector('.zone-frame-label')!.textContent).toBe('Production');
    expect(zone({}, environmentZoneDef, { displayName: undefined }).querySelector('.zone-frame-label')!.textContent).toBe('prod');
  });
  it('shows "trust: <level>" only on a zone that sets trust itself', () => {
    expect(zone({ setsTrust: true, trust: 'internal' }).querySelector('.zone-frame-tag')?.textContent).toBe('trust: internal');
    expect(zone().querySelector('.zone-frame-tag')).toBeNull();
  });
  it.each([['zone/vendor', vendorZoneDef, 'lucide-cloud-cog'], ['zone/cloud-account', cloudAccountZoneDef, 'lucide-cloud']] as const)(
    'puts the cloud mark on a %s label', (_type, def, icon) => {
      expect(zone({}, def).querySelector(`.zone-frame-label svg.${icon}`)).not.toBeNull();
    });
  it('lets pointer events through its body; only the label and the line take them', () => {
    expect([...zone().querySelectorAll<HTMLElement>('.zone-frame-hit')].map((el) => el.dataset.side)).toEqual(['top', 'right', 'bottom', 'left']);
    expect(rule('.zone-frame')).toMatch(/pointer-events:\s*none/);
    expect(rule('.zone-frame-label')).toMatch(/pointer-events:\s*auto/);
    expect(rule('.zone-frame-hit')).toMatch(/pointer-events:\s*auto/);
  });
  it('has the default handles, after the line strips so a connection can start on the line', () => {
    const root = zone();
    const target = screen.getByTestId('handle-target');
    const source = screen.getByTestId('handle-source');
    expect([target.dataset.handleId, target.dataset.handlePosition, source.dataset.handleId, source.dataset.handlePosition])
      .toEqual(['target', 'left', 'source', 'right']);
    const lastStrip = [...root.querySelectorAll('.zone-frame-hit')].at(-1)!;
    expect(lastStrip.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('puts inbound ports on the left as targets and outbound ports on the right as sources, replacing the defaults', () => {
    const def: NodeDef = { ...environmentZoneDef, spec: { ...environmentZoneDef.spec, ports: [
      { name: 'in1', direction: 'inbound', protocol: ['http'] },
      { name: 'out1', direction: 'outbound', protocol: ['http'] },
      { name: 'in2', direction: 'inbound', protocol: ['http'] },
    ] } };
    zone({}, def);
    const targets = screen.getAllByTestId('handle-target');
    const sources = screen.getAllByTestId('handle-source');
    expect(targets.map((h) => [h.dataset.handleId, h.dataset.handlePosition, h.dataset.handleTitle])).toEqual([['in1', 'left', 'in1'], ['in2', 'left', 'in2']]);
    expect(sources.map((h) => [h.dataset.handleId, h.dataset.handlePosition, h.dataset.handleTitle])).toEqual([['out1', 'right', 'out1']]);
  });
  it('draws a selected zone in the selection style', () => {
    selected.add('prod');
    expect(zone().classList).toContain('selected');
  });
  it("shows not-allowed on a locked zone's label", () => {
    expect(zone({ locked: true }).classList).toContain('zone-frame-locked');
    expect(rule('.zone-frame-locked .zone-frame-label')).toMatch(/cursor:\s*not-allowed/);
  });
  it('never animates: canvas content changes instantly', () => expect(CSS).not.toMatch(/transition|animation|@keyframes/));

  describe('diff overlay', () => {
    for (const status of ['added', 'modified', 'removed'] as const) {
      it(`a ${status} frame takes diff-${status}, keeps its line class, and holds its label`, () => {
        const data = { node: { id: 'prod', type: 'zone/environment', displayName: 'Production' }, nodeDef: environmentZoneDef, isRef: false,
          diffStatus: status, frame: { setsTrust: true, trust: 'internal', width: 300, height: 200 } };
        const root = render(<ZoneFrameRenderer {...({ data } as unknown as Parameters<typeof ZoneFrameRenderer>[0])} />).container.firstElementChild as HTMLElement;
        expect(root.classList.contains(`diff-${status}`)).toBe(true);
        expect(root.classList.contains('zone-frame-trust')).toBe(true);
        expect(root.querySelector('.zone-frame-label')).not.toBeNull();
      });
    }

    it('a frame without a diff status has no diff class', () => {
      expect(zone({ setsTrust: true }).className).not.toMatch(/diff-/);
    });

    it('a ghost frame is marked zone-frame-ghost', () => {
      expect(zone({ ghost: true }).classList.contains('zone-frame-ghost')).toBe(true);
      expect(zone().classList.contains('zone-frame-ghost')).toBe(false);
    });

    it('the diff rules recolour the line and never change its width or animate', () => {
      const rules = CSS.match(/[^{}]*\.diff-(added|removed|modified)[^{}]*\{[^}]*\}/g) ?? [];
      expect(rules.length).toBeGreaterThanOrEqual(6);
      for (const r of rules) {
        expect(r).not.toMatch(/border(-[a-z]+)?-width|\bborder\s*:/);
        expect(r).not.toMatch(/transition/);
      }
    });

    it('the line rules out-rank hover and selection (three classes or more)', () => {
      const lines = CSS.match(/[^{}]*\.diff-(added|removed|modified)\s*\{[^}]*border-color[^}]*\}/g) ?? [];
      expect(lines).toHaveLength(3);
      for (const r of lines) {
        const sel = r.split('{')[0];
        expect((sel.match(/\.[a-z-]+/g) ?? []).length).toBeGreaterThanOrEqual(3);
      }
    });

    it('nothing on a ghost frame takes pointer events', () => {
      expect(CSS).toMatch(/\.zone-frame\.zone-frame-ghost \*[^{]*\{[^}]*pointer-events:\s*none/);
    });
  });
});
