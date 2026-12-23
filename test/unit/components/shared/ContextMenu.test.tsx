import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import { ContextMenu } from '@/components/shared/ContextMenu';
import { CanvasKey } from '@/components/canvas/CanvasKey';
import { useUiStore } from '@/store/uiStore';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const initial = useUiStore.getState();

beforeEach(() => {
  useUiStore.setState(initial, true);
});

function pressEscape(): void {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => {
    document.body.dispatchEvent(event);
  });
}

const noop = () => {};
function menu(onClose: () => void) {
  return (
    <ContextMenu
      menu={{ target: { kind: 'canvas' }, x: 0, y: 0 }}
      onClose={onClose}
      onCanvasFitView={noop}
      onNodeEditProperties={noop}
      onNodeAddNote={noop}
      onNodeDelete={noop}
      onRefNodeDiveIn={noop}
      onEdgeEdit={noop}
      onEdgeDelete={noop}
    />
  );
}

describe('ContextMenu Escape', () => {
  let canvasEscape: ReturnType<typeof vi.fn<(e: KeyboardEvent) => void>>;
  beforeEach(() => {
    canvasEscape = vi.fn<(e: KeyboardEvent) => void>();
    window.addEventListener('keydown', canvasEscape);
    return () => window.removeEventListener('keydown', canvasEscape);
  });

  it('closes only the menu when the Key was opened first', () => {
    useUiStore.setState({ showCanvasKey: true });
    const onClose = vi.fn();
    renderInSession(<CanvasKey />, session);
    renderInSession(menu(onClose), session);
    pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().showCanvasKey).toBe(true);
    expect(canvasEscape).not.toHaveBeenCalled();
  });

  it('closes only the menu when the menu was opened first', () => {
    useUiStore.setState({ showCanvasKey: true });
    const onClose = vi.fn();
    renderInSession(menu(onClose), session);
    renderInSession(<CanvasKey />, session);
    pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().showCanvasKey).toBe(true);
    expect(canvasEscape).not.toHaveBeenCalled();
  });

  it('still lets Escape close the Key when no menu is open', () => {
    useUiStore.setState({ showCanvasKey: true });
    renderInSession(<CanvasKey />, session);
    pressEscape();
    expect(useUiStore.getState().showCanvasKey).toBe(false);
  });
});
