import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { ValidationPanel } from '@/components/panels/ValidationPanel';
import { useValidationStore } from '@/store/validationStore';
import { revealNode } from '@/lib/revealNode';
import type { ValidationReport } from '@/core/validation';
import { ROOT_CANVAS_KEY, MAIN_CANVAS_FILE, type LoadIssue } from '@/storage/fileResolver';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

vi.mock('@/lib/revealNode', () => ({
  revealNode: vi.fn(),
}));

const mockRunValidation = vi.fn();

vi.mock('@/store/validationStore', () => {
  const state = { report: null as ValidationReport | null, status: 'idle' as const };
  const useValidationStore = vi.fn((selector: (s: typeof state) => unknown) => selector(state));
  (useValidationStore as any).getState = () => ({ ...state, runValidation: mockRunValidation });
  (useValidationStore as any).__setState = (next: Partial<typeof state>) => Object.assign(state, next);
  return { useValidationStore, createValidationStore: () => ({ getState: (useValidationStore as any).getState }) };
});

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function setReport(report: ValidationReport | null) {
  (useValidationStore as any).__setState({ report });
}

describe('ValidationPanel', () => {
  beforeEach(() => {
    mockRunValidation.mockClear();
    vi.mocked(revealNode).mockClear();
    setReport(null);
  });

  it('shows an "all clear" state when there is no report or no findings', () => {
    renderInSession(<ValidationPanel />, session);
    expect(screen.getByText(/all clear|no findings|looks clean/i)).toBeTruthy();
    expect(screen.queryAllByTestId('validation-finding')).toHaveLength(0);
  });

  it('renders a project-level finding that has a file but no node, and clicking it reveals nothing', () => {
    setReport({
      canvasId: '__root__',
      ranAt: 0,
      summary: { error: 0, critical: 0, warning: 1, info: 0, total: 1 },
      findings: [
        { ruleId: 'nodedef-copy-outdated', severity: 'warning', title: 'Nodedef copy outdated', message: 'old.yaml is an older copy', canvasId: '__root__', file: 'archcanvas/nodedefs/old.yaml', source: 'integrity' },
      ],
    });
    renderInSession(<ValidationPanel />, session);
    expect(screen.getByText('old.yaml is an older copy')).toBeTruthy();
    expect(screen.queryByText(/undefined/)).toBeNull();
    fireEvent.click(screen.getByTestId('validation-finding'));
    expect(revealNode).not.toHaveBeenCalled();
  });

  it('renders findings grouped by severity', () => {
    setReport({
      canvasId: '__root__',
      ranAt: 0,
      summary: { error: 0, critical: 1, warning: 1, info: 1, total: 3 },
      findings: [
        { ruleId: 'public-no-waf-auth', severity: 'critical', title: 'Gateway', message: 'exposed', canvasId: '__root__', nodeId: 'gw-a', source: 'builtin-rule' },
        { ruleId: 'db-no-backup', severity: 'warning', title: 'Database', message: 'no backup', canvasId: '__root__', nodeId: 'db-a', source: 'builtin-rule' },
        { ruleId: 'review-hint', severity: 'info', title: 'Service', message: 'consider rate limiting', canvasId: '__root__', nodeId: 'svc-a', source: 'review-hint' },
      ],
    });
    renderInSession(<ValidationPanel />, session);
    const findings = screen.getAllByTestId('validation-finding');
    expect(findings).toHaveLength(3);
    expect(screen.getByText('exposed')).toBeTruthy();
    expect(screen.getByText('no backup')).toBeTruthy();
    expect(screen.getByText('consider rate limiting')).toBeTruthy();
  });

  it('clicking a finding with a nodeId calls revealNode with its canvasId/nodeId', () => {
    setReport({
      canvasId: 'sub-a',
      ranAt: 0,
      summary: { error: 0, critical: 0, warning: 0, info: 1, total: 1 },
      findings: [
        { ruleId: 'orphan-node', severity: 'info', title: 'Orphan', message: 'no connections', canvasId: 'sub-a', nodeId: 'node-1', source: 'builtin-rule' },
      ],
    });
    renderInSession(<ValidationPanel />, session);
    fireEvent.click(screen.getByTestId('validation-finding'));
    expect(revealNode).toHaveBeenCalledWith(expect.objectContaining({ view: expect.any(Object) }), 'sub-a', 'node-1');
  });

  it('clicking the Validate button triggers runValidation', () => {
    renderInSession(<ValidationPanel />, session);
    fireEvent.click(screen.getByText('Validate'));
    expect(mockRunValidation).toHaveBeenCalled();
  });

  it('shows when validation last ran, and updates it on every run even when the findings are unchanged', () => {
    const ranAt = new Date(2026, 0, 1, 9, 5, 7).getTime();
    const checked = (at: number) =>
      `Checked ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    const empty = { canvasId: '__root__', findings: [], summary: { error: 0, critical: 0, warning: 0, info: 0, total: 0 } };

    setReport({ ...empty, ranAt });
    const { rerender } = renderInSession(<ValidationPanel />, session);
    expect(screen.getByTestId('validation-ran-at').textContent).toBe(checked(ranAt));

    setReport({ ...empty, ranAt: ranAt + 1000 });
    rerender(<ValidationPanel />);
    expect(screen.getByTestId('validation-ran-at').textContent).toBe(checked(ranAt + 1000));
    expect(checked(ranAt + 1000)).not.toBe(checked(ranAt));
  });

  it('renders an Errors group when an error finding exists, and not otherwise', () => {
    const base = { canvasId: '__root__', ranAt: 0 };
    setReport({
      ...base,
      summary: { error: 1, critical: 0, warning: 1, info: 0, total: 2 },
      findings: [
        { ruleId: 'placement-conflict', severity: 'error', title: 'Placement conflict', message: 'conflict', canvasId: '__root__', source: 'integrity' },
        { ruleId: 'db-no-backup', severity: 'warning', title: 'Database', message: 'no backup', canvasId: '__root__', source: 'builtin-rule' },
      ],
    });
    const { unmount } = renderInSession(<ValidationPanel />, session);
    expect(screen.getByText(/Errors \(1\)/)).toBeTruthy();
    unmount();

    setReport({
      ...base,
      summary: { error: 0, critical: 0, warning: 1, info: 0, total: 1 },
      findings: [
        { ruleId: 'db-no-backup', severity: 'warning', title: 'Database', message: 'no backup', canvasId: '__root__', source: 'builtin-rule' },
      ],
    });
    renderInSession(<ValidationPanel />, session);
    expect(screen.queryByText(/Errors/)).toBeNull();
  });
});

describe('ValidationPanel: Combined view section', () => {
  const file = (data: Record<string, unknown>) => ({ data, filePath: MAIN_CANVAS_FILE, diskHash: 'h' });

  function extendWith(rootData: Record<string, unknown>, errors: LoadIssue[], baseIssues: LoadIssue[] = []) {
    const root = file({ apiVersion: 'v1', extends: 'core', project: { name: 'Cloud' }, ...rootData });
    session.file.setState({
      extendsBase: 'core',
      project: {
        root,
        canvases: new Map([[ROOT_CANVAS_KEY, root]]),
        byFile: new Map([[MAIN_CANVAS_FILE, root]]),
        errors,
        extends: 'core',
      },
    } as never);
    session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY });
    session.base.setState({
      status: 'ready',
      baseName: 'core',
      canvases: new Map([[ROOT_CANVAS_KEY, { nodes: [{ id: 'api', type: 'compute/service' }] } as never]]),
      issues: baseIssues,
      version: 1,
    });
  }

  beforeEach(() => setReport(null));

  it('lists a patch-target-missing issue with its project name', () => {
    extendWith({ nodes: [{ id: 'ghost', args: { a: 1 } }] }, []);
    renderInSession(<ValidationPanel />, session);
    const section = screen.getByTestId('combined-issues');
    expect(section.textContent).toContain('Combined view');
    const row = screen.getAllByTestId('combined-issue')[0];
    expect(row.textContent).toContain('Cloud');
    expect(row.textContent).toContain('ghost');
  });

  it('lists base issues under the base name and own load issues with message and file', () => {
    extendWith(
      {},
      [{ code: 'ref-load-failed', severity: 'error', file: 'archcanvas/main.yaml', message: 'cannot read', target: 'archcanvas/db.yaml' }],
      [{ code: 'parse-error' as never, severity: 'error', file: 'archcanvas/x.yaml', message: 'bad yaml', project: 'core' }],
    );
    renderInSession(<ValidationPanel />, session);
    const rows = screen.getAllByTestId('combined-issue').map((r) => r.textContent ?? '');
    expect(rows.some((t) => t.includes('core') && t.includes('bad yaml') && t.includes('archcanvas/x.yaml'))).toBe(true);
    const own = rows.find((t) => t.includes('cannot read'))!;
    expect(own).toContain('Cloud');
    expect(own).toContain('archcanvas/main.yaml');
    expect(own).toContain('archcanvas/db.yaml');
  });

  it('renders the Combined view section once, however many findings there are', () => {
    extendWith({ nodes: [{ id: 'ghost', args: { a: 1 } }] }, []);
    setReport({
      canvasId: ROOT_CANVAS_KEY,
      findings: [{ ruleId: 'r', severity: 'warning', title: 'T', message: 'm', canvasId: ROOT_CANVAS_KEY, nodeId: 'api' } as never],
      summary: { error: 0, critical: 0, warning: 1, info: 0, total: 1 },
      ranAt: 0,
    });
    renderInSession(<ValidationPanel />, session);
    expect(screen.getAllByTestId('combined-issues')).toHaveLength(1);
    expect(screen.getAllByTestId('validation-finding')).toHaveLength(1);
    expect(screen.getAllByTestId('validation-finding')[0].querySelector('[data-testid="combined-issues"]')).toBeNull();
  });

  it('does not say the architecture looks clean while the Combined view has issues', () => {
    extendWith({ nodes: [{ id: 'ghost', args: { a: 1 } }] }, []);
    renderInSession(<ValidationPanel />, session);
    expect(screen.queryByText(/looks clean/i)).toBeNull();
    expect(screen.getByTestId('combined-issues')).toBeTruthy();
  });

  it('draws a warning as a warning and an error as an error, errors first', () => {
    extendWith(
      {},
      [],
      [
        { code: 'patch-target-missing', severity: 'warning', file: 'archcanvas/x.yaml', message: 'stale entry', project: 'core' },
        { code: 'ref-load-failed', severity: 'error', file: 'archcanvas/y.yaml', message: 'cannot read', project: 'core' },
      ],
    );
    renderInSession(<ValidationPanel />, session);
    const rows = screen.getAllByTestId('combined-issue');
    expect(rows.map((r) => r.getAttribute('data-severity'))).toEqual(['error', 'warning']);
    expect(rows[0].querySelector('span')!.className).toContain('text-destructive');
    expect(rows[1].querySelector('span')!.className).toContain('text-warning-foreground');
    expect(rows[1].textContent).toContain('stale entry');
  });

  it('has no section for a project that does not extend another', () => {
    session.file.setState({ extendsBase: undefined, project: { canvases: new Map(), byFile: new Map(), errors: [{ code: 'ref-load-failed', file: 'f', message: 'm', severity: 'error' }], extends: undefined } } as never);
    renderInSession(<ValidationPanel />, session);
    expect(screen.queryByTestId('combined-issues')).toBeNull();
  });
});
