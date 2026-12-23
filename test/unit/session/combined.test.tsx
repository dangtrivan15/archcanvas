import { describe, it, expect, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createSession, SessionProvider, type Session } from '@/session';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { getCombined, toCombined, useCombined, viewOf } from '@/store/combinedCanvas';
import { getFrameModel, shownProject, useFrameModel } from '@/store/frameModel';
import { combinedIssuesOf } from '@/store/combinedIssues';

const c = (x: Record<string, unknown>) => x as unknown as Canvas;

const sessions: Session[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
});

/** A session whose project extends a base that holds a node named `baseNode`; the same canvas ids in every session. */
function extending(baseNode: string): Session {
  const session = createSession();
  sessions.push(session);
  const loaded = { filePath: 'archcanvas/main.yaml', data: c({ nodes: [{ id: baseNode, displayName: `own ${baseNode}` }] }) };
  session.file.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT_CANVAS_KEY, loaded]]),
      byFile: new Map([['archcanvas/main.yaml', loaded]]),
      errors: [],
      extends: 'core',
    } as never,
  });
  session.base.setState({
    status: 'ready',
    baseName: 'core',
    version: 1,
    canvases: new Map([[ROOT_CANVAS_KEY, c({ nodes: [{ id: baseNode, type: 'compute/service' }] })]]),
  });
  return session;
}

const nodeIds = (canvas: Canvas | undefined) => (canvas?.nodes ?? []).map((n) => n.id);

describe('the combined view is computed from the session it is asked about', () => {
  it('two sessions with the same canvas id answer each its own view', () => {
    const a = extending('alpha');
    const b = extending('beta');
    expect(nodeIds(getCombined(a, ROOT_CANVAS_KEY)?.canvas)).toEqual(['alpha']);
    expect(nodeIds(getCombined(b, ROOT_CANVAS_KEY)?.canvas)).toEqual(['beta']);
    expect(nodeIds(viewOf(a, ROOT_CANVAS_KEY))).toEqual(['alpha']);
    expect(nodeIds(viewOf(b, ROOT_CANVAS_KEY))).toEqual(['beta']);
    expect(nodeIds(toCombined(a, new Map([[ROOT_CANVAS_KEY, c({})]])).get(ROOT_CANVAS_KEY))).toEqual(['alpha']);
    expect(nodeIds(toCombined(b, new Map([[ROOT_CANVAS_KEY, c({})]])).get(ROOT_CANVAS_KEY))).toEqual(['beta']);
  });

  it('frame models and shown projects are each session\'s own', () => {
    const a = extending('alpha');
    const b = extending('beta');
    expect(nodeIds(shownProject(a)?.root.data)).toEqual(['alpha']);
    expect(nodeIds(shownProject(b)?.root.data)).toEqual(['beta']);
    expect(getFrameModel(a, ROOT_CANVAS_KEY)).not.toBe(getFrameModel(b, ROOT_CANVAS_KEY));
    expect(getFrameModel(a, ROOT_CANVAS_KEY)).toBe(getFrameModel(a, ROOT_CANVAS_KEY));
  });

  it('issues are read from the session asked about', () => {
    const a = extending('alpha');
    const b = extending('beta');
    b.base.setState({ issues: [{ code: 'ref-invalid', message: 'bad ref' } as never] });
    expect(combinedIssuesOf(a, ROOT_CANVAS_KEY)).toEqual([]);
    expect(combinedIssuesOf(b, ROOT_CANVAS_KEY).map((i) => i.code)).toEqual(['ref-invalid']);
  });

  it('an unchanged view keeps its identity across calls, a changed input gives a new one', () => {
    const a = extending('alpha');
    const first = viewOf(a, ROOT_CANVAS_KEY);
    expect(viewOf(a, ROOT_CANVAS_KEY)).toBe(first);
    // Another session built from the same shapes never hands back this session's object.
    expect(viewOf(extending('alpha'), ROOT_CANVAS_KEY)).not.toBe(first);
    a.base.setState({ version: 2, canvases: new Map([[ROOT_CANVAS_KEY, c({ nodes: [{ id: 'alpha', type: 'x/y' }] })]]) });
    expect(viewOf(a, ROOT_CANVAS_KEY)).not.toBe(first);
  });

  it('a canvas only the base has is cached per base, not across sessions', () => {
    const a = extending('alpha');
    const b = extending('beta');
    a.base.setState({ canvases: new Map([['sub', c({ nodes: [{ id: 'a-sub', type: 'x/y' }] })]]) });
    b.base.setState({ canvases: new Map([['sub', c({ nodes: [{ id: 'b-sub', type: 'x/y' }] })]]) });
    expect(nodeIds(viewOf(a, 'sub'))).toEqual(['a-sub']);
    expect(nodeIds(viewOf(b, 'sub'))).toEqual(['b-sub']);
  });

  it('a base-only canvas keeps its identity when another session is read in between', () => {
    const a = extending('alpha');
    const b = extending('beta');
    a.base.setState({ canvases: new Map([['sub', c({ nodes: [{ id: 'a-sub', type: 'x/y' }] })]]) });
    b.base.setState({ canvases: new Map([['sub', c({ nodes: [{ id: 'b-sub', type: 'x/y' }] })]]) });
    const first = getCombined(a, 'sub');
    getCombined(b, 'sub');
    expect(first).toBeDefined();
    expect(getCombined(a, 'sub')).toBe(first);
  });

  it('two providers render each its own view through the hooks', () => {
    const a = extending('alpha');
    const b = extending('beta');
    const wrap = (session: Session) => ({ children }: { children: ReactNode }) => (
      <SessionProvider session={session}>{children}</SessionProvider>
    );
    const ra = renderHook(() => nodeIds(useCombined(ROOT_CANVAS_KEY)?.canvas), { wrapper: wrap(a) });
    const rb = renderHook(() => nodeIds(useCombined(ROOT_CANVAS_KEY)?.canvas), { wrapper: wrap(b) });
    expect(ra.result.current).toEqual(['alpha']);
    expect(rb.result.current).toEqual(['beta']);
    const fa = renderHook(() => useFrameModel(ROOT_CANVAS_KEY), { wrapper: wrap(a) });
    const fb = renderHook(() => useFrameModel(ROOT_CANVAS_KEY), { wrapper: wrap(b) });
    expect(fa.result.current).toBe(getFrameModel(a, ROOT_CANVAS_KEY));
    expect(fb.result.current).toBe(getFrameModel(b, ROOT_CANVAS_KEY));
  });
});
