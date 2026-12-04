import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const cmds = vi.hoisted(() => ({
  canChangeBaseFolder: vi.fn(() => true),
  changeBaseFolder: vi.fn(),
}));
vi.mock('@/lib/baseCommands', () => cmds);

import { ExtendsIndicator } from '@/components/layout/ExtendsIndicator';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';
import { useUiStore } from '@/store/uiStore';
import { ROOT_CANVAS_KEY, MAIN_CANVAS_FILE } from '@/storage/fileResolver';

function setup(status: 'ready' | 'needs-folder', errors: unknown[] = []) {
  const root = { data: { apiVersion: 'v1', extends: 'core', project: { name: 'Cloud' } }, filePath: MAIN_CANVAS_FILE, doc: undefined, diskHash: 'h' };
  useFileStore.setState({
    extendsBase: 'core',
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[MAIN_CANVAS_FILE, root]]), errors, extends: 'core' },
  } as never);
  useBaseStore.setState({ status, baseName: 'core', canvases: new Map(), issues: [], version: 1 });
}

describe('ExtendsIndicator (status bar)', () => {
  beforeEach(() => {
    cmds.changeBaseFolder.mockReset();
    cmds.canChangeBaseFolder.mockReturnValue(true);
  });

  it('shows "extends core" with no count when there are no issues', () => {
    setup('ready');
    render(<ExtendsIndicator />);
    expect(screen.getByTestId('extends-indicator').textContent).toContain('extends core');
    expect(screen.queryByTestId('extends-errors')).toBeNull();
    expect(screen.queryByTestId('extends-warnings')).toBeNull();
  });

  it('shows the error count next to it, and the count opens the validation panel', () => {
    setup('ready', [{ code: 'ref-load-failed', severity: 'error', file: 'f', message: 'm' }]);
    const open = vi.fn();
    useUiStore.setState({ openValidationPanel: open } as never);
    render(<ExtendsIndicator />);
    const count = screen.getByTestId('extends-errors');
    expect(count.textContent).toBe('1 combined view error');
    expect(screen.queryByTestId('extends-warnings')).toBeNull();
    fireEvent.click(count);
    expect(open).toHaveBeenCalled();
  });

  it('counts warnings apart from errors, in the warning colour', () => {
    setup('ready', [
      { code: 'ref-load-failed', severity: 'error', file: 'f', message: 'm' },
      { code: 'patch-target-missing', severity: 'warning', file: 'f', message: 'w1' },
      { code: 'patch-target-missing', severity: 'warning', file: 'g', message: 'w2' },
    ]);
    render(<ExtendsIndicator />);
    expect(screen.getByTestId('extends-errors').textContent).toBe('1 combined view error');
    const warnings = screen.getByTestId('extends-warnings');
    expect(warnings.textContent).toBe('2 warnings');
    expect(warnings.className).toContain('text-amber-500');
    expect(warnings.className).not.toContain('text-red-500');
  });

  it('warnings alone are not shown as errors', () => {
    setup('ready', [{ code: 'patch-target-missing', severity: 'warning', file: 'f', message: 'w' }]);
    render(<ExtendsIndicator />);
    expect(screen.queryByTestId('extends-errors')).toBeNull();
    expect(screen.getByTestId('extends-warnings').textContent).toBe('1 combined view warning');
  });

  it('names the immediate base, not a deeper failing one', () => {
    setup('ready');
    useBaseStore.setState({ baseName: 'deep' });
    render(<ExtendsIndicator />);
    expect(screen.getByTestId('extends-indicator').textContent).toBe('extends core');
  });

  it('on the web, clicking "extends core" changes the base folder', () => {
    setup('needs-folder');
    render(<ExtendsIndicator />);
    fireEvent.click(screen.getByTestId('extends-indicator'));
    expect(cmds.changeBaseFolder).toHaveBeenCalled();
  });

  it('where the folder cannot be changed, the item is plain text', () => {
    cmds.canChangeBaseFolder.mockReturnValue(false);
    setup('ready');
    render(<ExtendsIndicator />);
    expect(screen.getByTestId('extends-indicator').tagName).toBe('SPAN');
  });
});
