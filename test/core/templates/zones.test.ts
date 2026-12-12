import { describe, it, expect } from 'vitest';
import { getAllTemplates, getTemplateById } from '@/core/templates/loader';
import { applyTemplate } from '@/core/templates/apply';
import type { ArchTemplate } from '@/core/templates/schema';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { buildProjectModel } from '@/core/overlay';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { isZoneNode } from '@/types';
import { buildFrameModel } from '@/core/frames/model';
import { resolvePushes } from '@/core/frames/push';
import type { Box, Point } from '@/core/frames/types';

const { registry } = createRegistry(loadBuiltins(), new Map());
const SIZE = { width: 200, height: 100 };
const VENDORS = [
  { template: 'frontend-spa', id: 'auth0', displayName: 'Auth0', contains: ['auth'] },
  { template: 'mobile-backend', id: 'firebase', displayName: 'Firebase', contains: ['auth', 'push-service'] },
  { template: 'cicd-pipeline', id: 'docker-hub', displayName: 'Docker Hub', contains: ['registry'] },
];

async function viewOf(t: ArchTemplate) {
  const fs = new InMemoryFileSystem('Template');
  await applyTemplate(fs, t);
  return loadResolvedProject(fs, null);
}
const withoutZones = (t: ArchTemplate): ArchTemplate =>
  ({ ...t, canvas: { ...t.canvas, nodes: (t.canvas.nodes ?? []).filter((n) => !isZoneNode(n)) } });

describe('template vendor zones', () => {
  it('only the three vendor zones exist', () => {
    const ids = getAllTemplates()
      .flatMap((t) => (t.canvas.nodes ?? []).filter((n) => isZoneNode(n)).map((n) => `${t.id}:${n.id}`))
      .sort();
    expect(ids).toEqual(['cicd-pipeline:docker-hub', 'frontend-spa:auth0', 'mobile-backend:firebase']);
  });

  it.each(VENDORS)('$template has the $displayName vendor zone', async ({ template, id, displayName, contains }) => {
    const t = getTemplateById(template)!;
    const node = (t.canvas.nodes ?? []).find((n) => n.id === id)!;
    expect(node).toMatchObject({ type: 'zone/vendor', displayName, contains });
    expect((node as { trust?: string }).trust).toBeUndefined();
    const model = buildFrameModel((await viewOf(t)).project, ROOT_CANVAS_KEY);
    expect(model.frames.get(id)).toMatchObject({ members: contains, setsTrust: false });
  });

  for (const t of getAllTemplates()) {
    describe(t.id, () => {
      it('opens with no pushes', async () => {
        const view = await viewOf(t);
        for (const [canvasId, canvas] of view.project.canvases) {
          const model = buildFrameModel(view.project, canvasId);
          const boxes = new Map<string, Box>();
          const zoneOrigins = new Map<string, Point>();
          for (const n of canvas.data.nodes ?? []) {
            const p = (n as { position?: { x: number; y: number } }).position;
            if (!p) continue;
            if (model.frames.has(n.id)) zoneOrigins.set(n.id, { x: p.x, y: p.y });
            else boxes.set(n.id, { x: p.x, y: p.y, ...SIZE });
          }
          expect([...resolvePushes(model, boxes, zoneOrigins).keys()], canvasId).toEqual([]);
        }
      });

      it('adds no trust or placement findings', async () => {
        const after = buildProjectModel(await viewOf(t), registry).trustFindings;
        const before = buildProjectModel(await viewOf(withoutZones(t)), registry).trustFindings;
        expect(after).toEqual(before);
        expect(after).toEqual([]);
      });
    });
  }
});
