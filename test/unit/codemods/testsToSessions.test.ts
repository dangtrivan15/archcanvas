import { describe, it, expect, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadContext, readHookMap, run, transform } from '../../../scripts/codemods/tests-to-sessions';
import { SHELL_TESTS, TEST_EXEMPT } from '../../helpers/sessionExemptions';

const ctx = loadContext();
const STORE_TEST = 'test/unit/store/example.test.ts';
const COMPONENT_TEST = 'test/unit/components/Example.test.tsx';

/** A fixture: the template's text without its first line break and its common indentation. */
function code(strings: TemplateStringsArray): string {
  const lines = strings.raw.join('').replace(/^\n/, '').split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
  return lines.map((l) => l.slice(indent)).join('\n');
}

/** Converts `source`, then checks a second run changes nothing. */
function convert(source: string, path = STORE_TEST, c = ctx) {
  const once = transform(source, path, c);
  const twice = transform(once.output, path, c);
  expect(twice.output, 'a second run changes nothing').toBe(once.output);
  expect(twice.rewrites + twice.renders).toBe(0);
  return once;
}

const SESSION_BLOCK = code`
  let session: Session;
  beforeEach(() => {
    session = createTestSession();
  });
`;

describe('the hook map', () => {
  it('is read from the session store hooks under src-web/store', () => {
    const hooks = readHookMap();
    expect(hooks.size).toBe(16);
    expect(hooks.get('useRegistryStore')).toEqual({ key: 'types', module: '@/store/registryStore' });
    expect(hooks.get('useFileStore')).toEqual({ key: 'file', module: '@/store/fileStore' });
    expect(hooks.has('useUiStore')).toBe(false);
  });
});

describe('test mode', () => {
  it('rewrites a static in a beforeEach to the file session, which a top-level beforeEach makes', () => {
    const r = convert(code`
      import { describe, it, expect, beforeEach } from 'vitest';
      import { useFileStore } from '@/store/fileStore';
      import { useHistoryStore } from '@/store/historyStore';

      describe('example', () => {
        beforeEach(() => {
          useFileStore.setState({ status: 'idle' });
          useHistoryStore.getState().clear();
        });

        it('reads the store', () => {
          expect(useFileStore.getState().status).toBe('idle');
        });
      });
    `);
    expect(r.mode).toBe('test');
    expect(r.rewrites).toBe(3);
    expect(r.flags).toEqual([]);
    expect(r.output).toBe(code`
      import { describe, it, expect, beforeEach } from 'vitest';
      import { createTestSession } from '../../helpers/session';
      import type { Session } from '@/session';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      describe('example', () => {
        beforeEach(() => {
          session.file.setState({ status: 'idle' });
          session.history.getState().clear();
        });

        it('reads the store', () => {
          expect(session.file.getState().status).toBe('idle');
        });
      });
    `);
  });

  it('maps useRegistryStore to session.types, and adds beforeEach to the vitest import', () => {
    const r = convert(code`
      import { it, expect } from 'vitest';
      import { useRegistryStore } from '@/store/registryStore';

      it('reads the types', () => {
        expect(useRegistryStore.getState().status).toBe('idle');
      });
    `);
    expect(r.output).toBe(code`
      import { it, expect, beforeEach } from 'vitest';
      import { createTestSession } from '../../helpers/session';
      import type { Session } from '@/session';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      it('reads the types', () => {
        expect(session.types.getState().status).toBe('idle');
      });
    `);
  });

  it('turns the default session into the file session, deleting a local that only named it', () => {
    const r = convert(code`
      import { it, expect, beforeEach } from 'vitest';
      import { defaultSession } from '@/session';
      import { frameOf } from '@/store/frameModel';

      it('reads a frame', () => {
        const session = defaultSession();
        session.file.setState({ project: null });
        expect(frameOf(defaultSession(), 'x')).toBeNull();
      });
    `);
    expect(r.rewrites).toBe(2);
    expect(r.output).toBe(code`
      import { it, expect, beforeEach } from 'vitest';
      import type { Session } from '@/session';
      import { frameOf } from '@/store/frameModel';
      import { createTestSession } from '../../helpers/session';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      it('reads a frame', () => {
        session.file.setState({ project: null });
        expect(frameOf(session, 'x')).toBeNull();
      });
    `);
  });

  it('wraps render(ui) in the session', () => {
    const r = convert(
      code`
        import { it, expect, beforeEach } from 'vitest';
        import { render, screen } from '@testing-library/react';
        import { Banner } from '@/components/layout/Banner';
        import { useFileStore } from '@/store/fileStore';

        beforeEach(() => {
          useFileStore.setState({ error: 'Boom' });
        });

        it('shows the error', () => {
          render(<Banner />);
          expect(screen.getByText('Boom')).toBeTruthy();
        });
      `,
      COMPONENT_TEST,
    );
    expect(r.renders).toBe(1);
    expect(r.output).toBe(code`
      import { it, expect, beforeEach } from 'vitest';
      import { screen } from '@testing-library/react';
      import { Banner } from '@/components/layout/Banner';
      import { createTestSession, renderInSession } from '../../helpers/session';
      import type { Session } from '@/session';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      beforeEach(() => {
        session.file.setState({ error: 'Boom' });
      });

      it('shows the error', () => {
        renderInSession(<Banner />, session);
        expect(screen.getByText('Boom')).toBeTruthy();
      });
    `);
  });

  it("gives renderHook, and render with options, the session's wrapper", () => {
    const r = convert(
      code`
        import { it } from 'vitest';
        import { render, renderHook } from '@testing-library/react';
        import { useCanvasKeyboard } from '@/components/canvas/hooks/useCanvasKeyboard';
        import { useCanvasStore } from '@/store/canvasStore';

        it('binds the keys', () => {
          useCanvasStore.getState().clearSelection();
          renderHook(() => useCanvasKeyboard());
          renderHook(() => useCanvasKeyboard(), { initialProps: {} });
          render(<div />, {
            container: document.body,
          });
        });
      `,
      COMPONENT_TEST,
    );
    expect(r.renders).toBe(3);
    expect(r.output).toBe(code`
      import { it, beforeEach } from 'vitest';
      import { render, renderHook } from '@testing-library/react';
      import { useCanvasKeyboard } from '@/components/canvas/hooks/useCanvasKeyboard';
      import { createTestSession, wrapperFor } from '../../helpers/session';
      import type { Session } from '@/session';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      it('binds the keys', () => {
        session.canvas.getState().clearSelection();
        renderHook(() => useCanvasKeyboard(), { wrapper: wrapperFor(session) });
        renderHook(() => useCanvasKeyboard(), { wrapper: wrapperFor(session), initialProps: {} });
        render(<div />, {
          wrapper: wrapperFor(session),
          container: document.body,
        });
      });
    `);
  });

  it('flags a render that already has a wrapper, and leaves it', () => {
    const r = convert(
      code`
        import { it } from 'vitest';
        import { render } from '@testing-library/react';
        import { useFileStore } from '@/store/fileStore';
        import { Outer } from './Outer';

        it('renders', () => {
          useFileStore.getState().closeProject();
          render(<div />, { wrapper: Outer });
        });
      `,
      COMPONENT_TEST,
    );
    expect(r.renders).toBe(0);
    expect(r.output).toContain('render(<div />, { wrapper: Outer });');
    expect(r.flags).toEqual([{ line: 8, reason: expect.stringMatching(/already has a wrapper/) }]);
  });

  it('leaves vi.mock factories, and the hooks of mocked modules, as they are', () => {
    const source = code`
      import { it, expect, vi } from 'vitest';
      import { useGraphStore } from '@/store/graphStore';
      import { useFileStore } from '@/store/fileStore';

      vi.mock('@/store/graphStore', () => ({
        useGraphStore: Object.assign(vi.fn(), { getState: vi.fn() }),
      }));
      vi.mock('@/lib/reader', () => ({
        read: () => useFileStore.getState().project,
      }));

      it('stubs an action', () => {
        vi.mocked(useGraphStore.getState).mockReturnValue({} as never);
        expect(vi.mocked(useGraphStore)).toBeDefined();
      });
    `;
    const r = convert(source, COMPONENT_TEST);
    expect(r.output).toBe(source);
    expect(r.flags).toEqual([
      { line: 9, reason: expect.stringMatching(/inside a vi\.mock or vi\.hoisted factory/) },
      { line: 13, reason: expect.stringMatching(/on a mocked module/) },
    ]);
  });

  it('leaves page-wide stores alone', () => {
    const source = code`
      import { it, expect } from 'vitest';
      import { useUiStore } from '@/store/uiStore';
      import { useOpenStore } from '@/shell/openStore';

      it('opens the panel', () => {
        useUiStore.getState().openRightPanel();
        expect(useUiStore.getState().rightPanelOpen).toBe(true);
        expect(useOpenStore.getState().recents).toEqual([]);
      });
    `;
    const r = convert(source);
    expect(r).toMatchObject({ mode: 'test', output: source, rewrites: 0, flags: [] });
  });

  it('drops the imports it made unused, merges into the session imports, and adds each new import once', () => {
    const r = convert(
      code`
        import { describe, it, expect } from 'vitest';
        import { render, screen } from '@testing-library/react';
        import { createSession, defaultSession } from '@/session';
        import { useFileStore } from '@/store/fileStore';
        import { useGraphStore } from '@/store/graphStore';
        import { renderInSession } from '../helpers/session';
        import { Panel } from '@/components/panels/Panel';

        describe('panel', () => {
          it('renders the project', () => {
            useFileStore.getState().initializeEmptyProject('P');
            useGraphStore.getState().addNode('__root__', { id: 'a', type: 'compute/service' });
            render(<Panel />);
            renderInSession(<Panel />, createSession());
            expect(screen.getAllByText('P')).toHaveLength(2);
            expect(useFileStore.getState().status).toBe('loaded');
            expect(createSession()).not.toBe(defaultSession());
          });
        });
      `,
      'test/components/Merge.test.tsx',
    );
    expect(r.output).toBe(code`
      import { describe, it, expect, beforeEach } from 'vitest';
      import { screen } from '@testing-library/react';
      import { createSession, type Session } from '@/session';
      import { renderInSession, createTestSession } from '../helpers/session';
      import { Panel } from '@/components/panels/Panel';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      describe('panel', () => {
        it('renders the project', () => {
          session.file.getState().initializeEmptyProject('P');
          session.graph.getState().addNode('__root__', { id: 'a', type: 'compute/service' });
          renderInSession(<Panel />, session);
          renderInSession(<Panel />, createSession());
          expect(screen.getAllByText('P')).toHaveLength(2);
          expect(session.file.getState().status).toBe('loaded');
          expect(createSession()).not.toBe(session);
        });
      });
    `);
  });

  it('replaces a bridge import with the Session type from @/session', () => {
    const r = convert(code`
      import { it, expect, beforeEach } from 'vitest';
      import { defaultSession } from '@/session/bridge';
      import { toCombined } from '@/store/combinedCanvas';

      it('combines', () => {
        expect(toCombined(defaultSession(), 'x')).toBe('x');
      });
    `);
    expect(r.output).toBe(code`
      import { it, expect, beforeEach } from 'vitest';
      import { toCombined } from '@/store/combinedCanvas';
      import { createTestSession } from '../../helpers/session';
      import type { Session } from '@/session';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      it('combines', () => {
        expect(toCombined(session, 'x')).toBe('x');
      });
    `);
  });

  it('puts the session after the vi.mock header', () => {
    const r = convert(code`
      import { it, expect, vi } from 'vitest';
      import { useFileStore } from '@/store/fileStore';

      const mocks = vi.hoisted(() => ({ load: vi.fn() }));
      vi.mock('@/core/registry/loader', () => ({ load: mocks.load })); // the loader

      function seed() {
        useFileStore.getState().initializeEmptyProject('P');
      }

      it('seeds', () => {
        seed();
        expect(mocks.load).not.toHaveBeenCalled();
      });
    `);
    expect(r.output).toBe(code`
      import { it, expect, vi, beforeEach } from 'vitest';
      import { createTestSession } from '../../helpers/session';
      import type { Session } from '@/session';

      const mocks = vi.hoisted(() => ({ load: vi.fn() }));
      vi.mock('@/core/registry/loader', () => ({ load: mocks.load })); // the loader

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      function seed() {
        session.file.getState().initializeEmptyProject('P');
      }

      it('seeds', () => {
        seed();
        expect(mocks.load).not.toHaveBeenCalled();
      });
    `);
  });

  it('leaves a static that runs at import or collection time, and flags it', () => {
    const r = convert(code`
      import { describe, it, beforeEach } from 'vitest';
      import { useBaseStore } from '@/store/baseStore';

      const realLoad = useBaseStore.getState().load;

      beforeEach(() => {
        useBaseStore.setState({ load: realLoad });
      });

      describe('collection', () => {
        const status = useBaseStore.getState().status;
        it('reads', () => void status);
      });
    `);
    expect(r.output).toContain('const realLoad = useBaseStore.getState().load;');
    expect(r.output).toContain('const status = useBaseStore.getState().status;');
    expect(r.output).toContain('  session.base.setState({ load: realLoad });');
    expect(r.output).toContain("import { useBaseStore } from '@/store/baseStore';");
    expect(r.output).toContain(SESSION_BLOCK);
    expect(r.flags).toEqual([
      { line: 4, reason: expect.stringMatching(/runs at import or collection time/) },
      { line: 11, reason: expect.stringMatching(/runs at import or collection time/) },
    ]);
  });

  it("flags a store-and-default identity check rather than make it compare a store with itself", () => {
    const r = convert(code`
      import { it, expect } from 'vitest';
      import { defaultSession } from '@/session';
      import { useFileStore } from '@/store/fileStore';

      it('the statics reach the default session', () => {
        expect(useFileStore.getState()).toBe(defaultSession().file.getState());
      });
    `);
    expect(r.rewrites).toBe(0);
    expect(r.output).toContain('expect(useFileStore.getState()).toBe(defaultSession().file.getState());');
    expect(r.flags).toEqual([{ line: 6, reason: expect.stringMatching(/identity check/) }]);
  });

  it('flags a local `session` that would capture the rewrite', () => {
    const r = convert(
      code`
        import { it } from 'vitest';
        import { render } from '@testing-library/react';
        import { createSession, type Session } from '@/session';
        import { useFileStore } from '@/store/fileStore';
        import { Panel } from './Panel';

        function renderPanel(session?: Session) {
          return render(<Panel />);
        }

        it('renders', () => {
          useFileStore.getState().closeProject();
          renderPanel(createSession());
        });
      `,
      COMPONENT_TEST,
    );
    expect(r.flags).toEqual([{ line: 8, reason: expect.stringMatching(/a local `session`/) }]);
    expect(r.output).toContain('  return render(<Panel />);');
    expect(r.output).toContain('  session.file.getState().closeProject();');
  });

  it('flags a store module re-imported inside a test, and the resetModules that goes with it', () => {
    const r = convert(code`
      import { it, expect, vi } from 'vitest';

      it('starts fresh', async () => {
        vi.resetModules();
        const { useDiffStore } = await import('@/store/diffStore');
        expect(useDiffStore).toBeDefined();
      });
    `);
    expect(r.flags.map((f) => f.line)).toEqual([4, 5]);
  });

  it('flags a store hook imported inside a test, which it cannot rewrite', () => {
    const r = convert(code`
      import { it, expect } from 'vitest';

      it('reads the selection', async () => {
        const { useCanvasStore } = await import('@/store/canvasStore');
        expect(useCanvasStore.getState().selectedNodeIds.size).toBe(0);
      });
    `);
    expect(r.flags).toEqual([{ line: 4, reason: expect.stringMatching(/out of this script's reach/) }]);
  });

  it("doesn't flag a re-import of a mocked or page-wide module", () => {
    const r = convert(code`
      import { it, expect, vi } from 'vitest';

      vi.mock('@/store/fileStore', () => ({ useFileStore: vi.fn() }));

      it('re-imports', async () => {
        const { useFileStore } = await import('@/store/fileStore');
        vi.resetModules();
        const fresh = await import('@/shell/registryService');
        expect([useFileStore, fresh]).toHaveLength(2);
      });
    `);
    expect(r.flags).toEqual([]);
  });

  it("doesn't flag a store's other exports imported inside a test when nothing resets the modules", () => {
    const r = convert(code`
      import { it, expect } from 'vitest';

      it('imports a helper', async () => {
        const { subscribeValidationAutoRun } = await import('@/store/validationStore');
        expect(subscribeValidationAutoRun).toBeDefined();
      });
    `);
    expect(r.flags).toEqual([]);
  });

  it('rewrites a top-level `await import` of a store, drops the binding it no longer needs, and puts the session after it', () => {
    const r = convert(code`
      import { it, expect, beforeEach } from 'vitest';

      const { stringify } = await import('yaml');
      const { useFileStore } = await import('@/store/fileStore');
      type Status = string;

      it('opens', () => {
        expect(useFileStore.getState().status).toBe<Status>(stringify('idle').trim());
      });
    `);
    expect(r.output).toBe(code`
      import { it, expect, beforeEach } from 'vitest';
      import { createTestSession } from '../../helpers/session';
      import type { Session } from '@/session';

      const { stringify } = await import('yaml');

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      type Status = string;

      it('opens', () => {
        expect(session.file.getState().status).toBe<Status>(stringify('idle').trim());
      });
    `);
  });
});

describe('shell mode', () => {
  it('reaches the website session through currentSession() at each use', () => {
    const r = convert(
      code`
        import { it, expect, beforeEach } from 'vitest';
        import { useOpenStore } from '@/shell/openStore';
        import { useFileStore } from '@/store/fileStore';

        beforeEach(() => {
          useFileStore.setState({ status: 'idle' });
        });

        it('opens a folder', async () => {
          await useOpenStore.getState().open();
          expect(useFileStore.getState().status).toBe('loaded');
        });
      `,
      'test/store/example-open.test.ts',
    );
    expect(r.mode).toBe('shell');
    expect(r.rewrites).toBe(2);
    expect(r.output).toBe(code`
      import { it, expect, beforeEach } from 'vitest';
      import { useOpenStore } from '@/shell/openStore';
      import { currentSession } from '@/shell/currentSession';

      beforeEach(() => {
        currentSession().file.setState({ status: 'idle' });
      });

      it('opens a folder', async () => {
        await useOpenStore.getState().open();
        expect(currentSession().file.getState().status).toBe('loaded');
      });
    `);
  });

  it('flags a check that the shell acts on the default session', () => {
    const r = convert(code`
      import { it, expect } from 'vitest';
      import { startRegistryService } from '@/shell/registryService';
      import { currentSession } from '@/shell/currentSession';
      import { defaultSession } from '@/session';

      it('acts on the website session', () => {
        expect(currentSession()).toBe(defaultSession());
        startRegistryService();
      });
    `);
    expect(r.mode).toBe('shell');
    expect(r.output).toContain('expect(currentSession()).toBe(defaultSession());');
    expect(r.flags).toEqual([{ line: 7, reason: expect.stringMatching(/identity check/) }]);
  });

  it('is test mode when the shell module is mocked', () => {
    const r = transform(
      code`
        import { it, vi } from 'vitest';
        import { useOpenStore } from '@/shell/openStore';
        import { useFileStore } from '@/store/fileStore';

        vi.mock('@/shell/openStore', () => ({ useOpenStore: { getState: () => ({ open: vi.fn() }) } }));

        it('opens', async () => {
          await useOpenStore.getState().open();
          useFileStore.getState().closeProject();
        });
      `,
      STORE_TEST,
      ctx,
    );
    expect(r.mode).toBe('test');
    expect(r.output).toContain('  session.file.getState().closeProject();');
  });
});

describe('skip mode and --renders-only', () => {
  it('leaves an exempt file as it is', () => {
    const source = code`
      import { it, expect } from 'vitest';
      import { useFileStore } from '@/store/fileStore';
      it('x', () => expect(useFileStore.getState()).toBeDefined());
    `;
    expect(transform(source, 'test/unit/session/bridge.test.tsx', ctx)).toMatchObject({ mode: 'skip', output: source, rewrites: 0 });
  });

  it('wraps the renders of a file with no statics, and gives it a session', () => {
    const source = code`
      import { it, expect } from 'vitest';
      import { render, screen } from '@testing-library/react';
      import { Toolbar } from '@/components/layout/Toolbar';

      it('renders', () => {
        render(<Toolbar />);
        expect(screen.getByRole('toolbar')).toBeTruthy();
      });
    `;
    expect(transform(source, COMPONENT_TEST, ctx).output).toBe(source);
    const r = convert(source, COMPONENT_TEST, { ...ctx, rendersOnly: true });
    expect(r.output).toBe(code`
      import { it, expect, beforeEach } from 'vitest';
      import { screen } from '@testing-library/react';
      import { Toolbar } from '@/components/layout/Toolbar';
      import { createTestSession, renderInSession } from '../../helpers/session';
      import type { Session } from '@/session';

      let session: Session;
      beforeEach(() => {
        session = createTestSession();
      });

      it('renders', () => {
        renderInSession(<Toolbar />, session);
        expect(screen.getByRole('toolbar')).toBeTruthy();
      });
    `);
  });
});

describe('the command line', () => {
  const source = code`
    import { it, beforeEach } from 'vitest';
    import { useBaseStore } from '@/store/baseStore';

    const realLoad = useBaseStore.getState().load;
    beforeEach(() => useBaseStore.setState({ load: realLoad }));
    it('x', () => {});
  `;
  const io = () => ({ read: vi.fn(() => source), write: vi.fn(), log: vi.fn() });
  const printed = (log: ReturnType<typeof io>['log']) => log.mock.calls.map((c) => String(c[0]));

  it('--list prints each mode and flag as file:line: reason, ends with the totals, and writes nothing', () => {
    const fake = io();
    expect(run(['--list', STORE_TEST, 'test/unit/session/bridge.test.tsx'], fake)).toBe(0);
    expect(fake.write).not.toHaveBeenCalled();
    const lines = printed(fake.log);
    expect(lines).toContain(`${STORE_TEST}:4: a static that runs at import or collection time, before any test session exists: useBaseStore.getState`);
    expect(lines.some((l) => /^test\s+test\/unit\/store\/example\.test\.ts/.test(l))).toBe(true);
    expect(lines.some((l) => /^skip\s+test\/unit\/session\/bridge\.test\.tsx/.test(l))).toBe(true);
    expect(lines.at(-1)).toBe('2 files: test 1, shell 0, skip 1; 1 flagged file (1 flag)');
  });

  it('without --list, writes each changed file in place and prints the flags', () => {
    const fake = io();
    run([STORE_TEST], fake);
    expect(fake.write).toHaveBeenCalledTimes(1);
    expect(fake.write.mock.calls[0][0]).toBe(join(ROOT, STORE_TEST));
    expect(fake.write.mock.calls[0][1]).toContain('beforeEach(() => session.base.setState({ load: realLoad }));');
    expect(printed(fake.log)).toContain(`${STORE_TEST}:4: a static that runs at import or collection time, before any test session exists: useBaseStore.getState`);
  });
});

describe('the exemption lists', () => {
  it('name files that exist, once each, and no file is on both', () => {
    for (const f of [...TEST_EXEMPT, ...SHELL_TESTS]) expect(existsSync(join(ROOT, f)), f).toBe(true);
    expect(new Set([...TEST_EXEMPT, ...SHELL_TESTS]).size).toBe(TEST_EXEMPT.length + SHELL_TESTS.length);
  });
});
