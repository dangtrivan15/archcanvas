import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import * as commands from '@/lib/baseCommands';
import type { Session } from '@/session';

import { ExtendsIndicator } from '@/components/layout/ExtendsIndicator';
import { useUiStore } from '@/store/uiStore';
import { ROOT_CANVAS_KEY, MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import { createTestSession, renderInSession } from '../../../helpers/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function setup(status: 'ready' | 'failed', errors: unknown[] = []) {
  const root = { data: { apiVersion: 'v1', extends: 'core', project: { name: 'Cloud' } }, filePath: MAIN_CANVAS_FILE, diskHash: 'h' };
  session.file.setState({
    extendsBase: 'core',
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[MAIN_CANVAS_FILE, root]]), errors, extends: 'core' },
  } as never);
  session.base.setState({ status, baseName: 'core', canvases: new Map(), issues: [], version: 1 });
}

describe('ExtendsIndicator (status bar)', () => {
  it('shows "extends core" with no count when there are no issues', () => {
    setup('ready');
    renderInSession(<ExtendsIndicator />, session);
    expect(screen.getByTestId('extends-indicator').textContent).toContain('extends core');
    expect(screen.queryByTestId('extends-errors')).toBeNull();
    expect(screen.queryByTestId('extends-warnings')).toBeNull();
  });

  it('shows the error count next to it, and the count opens the validation panel', () => {
    setup('ready', [{ code: 'ref-load-failed', severity: 'error', file: 'f', message: 'm' }]);
    const open = vi.fn();
    useUiStore.setState({ openValidationPanel: open } as never);
    renderInSession(<ExtendsIndicator />, session);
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
    renderInSession(<ExtendsIndicator />, session);
    expect(screen.getByTestId('extends-errors').textContent).toBe('1 combined view error');
    const warnings = screen.getByTestId('extends-warnings');
    expect(warnings.textContent).toBe('2 warnings');
    expect(warnings.className).toContain('text-warning-foreground');
    expect(warnings.className).not.toContain('text-destructive');
  });

  it('warnings alone are not shown as errors', () => {
    setup('ready', [{ code: 'patch-target-missing', severity: 'warning', file: 'f', message: 'w' }]);
    renderInSession(<ExtendsIndicator />, session);
    expect(screen.queryByTestId('extends-errors')).toBeNull();
    expect(screen.getByTestId('extends-warnings').textContent).toBe('1 combined view warning');
  });

  it('names the immediate base, not a deeper failing one', () => {
    setup('ready');
    session.base.setState({ baseName: 'deep' });
    renderInSession(<ExtendsIndicator />, session);
    expect(screen.getByTestId('extends-indicator').textContent).toBe('extends core');
  });

  describe('a git pin', () => {
    const REV = '3f2a9c1' + 'd'.repeat(33);
    const pinned = (entry: Record<string, unknown>) => {
      setup('ready');
      const root = { data: { apiVersion: 'v1', extends: 'core', projects: { core: entry } }, filePath: MAIN_CANVAS_FILE, diskHash: 'h' };
      session.file.setState({
        project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map(), errors: [], extends: 'core' },
      } as never);
    };
    const openMenu = () => {
      const trigger = screen.getByTestId('extends-indicator');
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    };

    it('shows the short commit next to the base', () => {
      pinned({ git: 'https://github.com/acme/core', rev: REV });
      renderInSession(<ExtendsIndicator />, session);
      expect(screen.getByTestId('extends-indicator').textContent).toBe('extends core @3f2a9c1');
    });

    it('its menu updates the pin and views the base on GitHub', async () => {
      pinned({ git: 'https://github.com/acme/core', rev: REV });
      const update = vi.spyOn(commands, 'updatePinnedProject').mockResolvedValue();
      const view = vi.spyOn(commands, 'viewBaseOnGitHub').mockReturnValue();
      renderInSession(<ExtendsIndicator />, session);
      openMenu();
      fireEvent.click(await screen.findByText('Update to latest'));
      expect(update.mock.calls.at(-1)?.[0]).toBe(session);
      expect(update.mock.calls.at(-1)?.[1]).toBe('core');
      openMenu();
      fireEvent.click(await screen.findByText('View on GitHub'));
      expect(view.mock.calls.at(-1)?.[0]).toBe(session);
      update.mockRestore();
      view.mockRestore();
    });

    it('a pin without a rev shows no commit but still has the menu', () => {
      pinned({ git: 'https://github.com/acme/core' });
      renderInSession(<ExtendsIndicator />, session);
      const item = screen.getByTestId('extends-indicator');
      expect(item.textContent).toBe('extends core');
      expect(item.tagName).toBe('BUTTON');
    });
  });

  it('the item is plain text, whatever state the base is in', () => {
    for (const status of ['ready', 'failed'] as const) {
      setup(status);
      const { unmount } = renderInSession(<ExtendsIndicator />, session);
      expect(screen.getByTestId('extends-indicator').tagName).toBe('SPAN');
      unmount();
    }
  });
});
