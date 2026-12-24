import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { act, within, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useCanvasKeyboard } from '@/components/canvas/hooks/useCanvasKeyboard';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { useFeatures } from '@/workbench/features';
import { CanvasKey } from '@/components/canvas/CanvasKey';
import { ContextMenu } from '@/components/shared/ContextMenu';
import { useUiStore } from '@/store/uiStore';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../helpers/session';
import { websiteGuest } from '@/guest';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const initial = useUiStore.getState();
beforeEach(() => {
  useUiStore.setState(initial, true);
});

const noop = () => {};

/** The canvas's and the app's keyboard hooks, in the app's order, with a focusable canvas root and two fields. */
function Workbench({ onGoUp = noop }: { onGoUp?: () => void }) {
  useCanvasKeyboard({ onGoUp });
  useAppKeyboard(useFeatures());
  return (
    <>
      <div data-testid="canvas-root" tabIndex={-1} />
      <input aria-label="Node name" />
      <div aria-label="Notes" contentEditable tabIndex={0} />
    </>
  );
}

function menu(onClose: () => void) {
  return (
    <ContextMenu
      key="menu"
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

function press(el: Element, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init });
  act(() => {
    el.dispatchEvent(e);
  });
  return e;
}

/** An element of the page outside the workbench: in an embed, the host page's own. */
function inPage<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el);
  onTestFinished(() => el.remove());
  return el;
}

interface Mounted {
  render(ui: ReactElement): RenderResult;
  /** Where the workbench's elements are found. */
  scope: HTMLElement;
}

const GUESTS: { name: string; mount: () => Mounted }[] = [
  {
    name: 'embed',
    mount: () => {
      const guest = mountEmbedGuest();
      return { render: (ui) => renderInGuest(ui, { session, guest }), scope: guest.box };
    },
  },
  {
    name: 'website',
    mount: () => ({ render: (ui) => renderInSession(ui, session), scope: document.body }),
  },
];

describe.each(GUESTS)('keys in the workbench: $name guest', ({ name, mount }) => {
  let w: Mounted;
  beforeEach(() => {
    w = mount();
  });
  const get = (testId: string) => within(w.scope).getByTestId(testId);
  const field = () => within(w.scope).getByLabelText('Node name');

  it.each(['canvas', 'Key'])('Escape closes the Key and stays on the level, with the %s mounted first', (first) => {
    useUiStore.setState({ showCanvasKey: true });
    const onGoUp = vi.fn();
    const canvas = <Workbench key="canvas" onGoUp={onGoUp} />;
    const key = <CanvasKey key="key" />;
    const r = w.render(first === 'canvas' ? <>{[canvas]}</> : <>{[key]}</>);
    r.rerender(<>{first === 'canvas' ? [canvas, key] : [key, canvas]}</>);

    const root = get('canvas-root');
    root.focus();
    press(root, 'Escape');
    expect(useUiStore.getState().showCanvasKey).toBe(false);
    expect(onGoUp).not.toHaveBeenCalled();

    press(root, 'Escape');
    expect(onGoUp).toHaveBeenCalledTimes(1);
  });

  it('Escape typed in a field leaves the Key open', () => {
    useUiStore.setState({ showCanvasKey: true });
    w.render(
      <>
        <Workbench />
        <CanvasKey />
      </>,
    );
    field().focus();
    press(field(), 'Escape');
    expect(useUiStore.getState().showCanvasKey).toBe(true);
  });

  it('Backspace and V typed in a field neither delete nor switch the tool', () => {
    const deleteSelection = vi.fn();
    session.canvas.setState({ deleteSelection } as never);
    session.tool.getState().setMode('pan');
    w.render(<Workbench />);
    field().focus();
    press(field(), 'Backspace');
    press(field(), 'v');
    expect(deleteSelection).not.toHaveBeenCalled();
    expect(session.tool.getState().mode).toBe('pan');
  });

  it('control: with the canvas root focused, Backspace deletes and V switches the tool', () => {
    const deleteSelection = vi.fn();
    session.canvas.setState({ deleteSelection } as never);
    session.tool.getState().setMode('pan');
    w.render(<Workbench />);
    get('canvas-root').focus();
    press(get('canvas-root'), 'Backspace');
    press(get('canvas-root'), 'v');
    expect(deleteSelection).toHaveBeenCalledTimes(1);
    expect(session.tool.getState().mode).toBe('select');
  });

  it('⌘S typed in a field doesn\'t save; with the canvas root focused it saves on the website, and an embed leaves it to the browser', () => {
    const save = vi.fn();
    session.file.setState({ save } as never);
    w.render(<Workbench />);
    field().focus();
    press(field(), 's', { metaKey: true });
    expect(save).not.toHaveBeenCalled();
    get('canvas-root').focus();
    const e = press(get('canvas-root'), 's', { metaKey: true });
    if (name === 'embed') {
      expect(save).not.toHaveBeenCalled();
      expect(e.defaultPrevented).toBe(false);
    } else {
      expect(save).toHaveBeenCalledTimes(1);
      expect(e.defaultPrevented).toBe(true);
    }
  });

  it('⌘B typed in rich text keeps it for bold; with the canvas root focused it folds the toolbar', () => {
    const toggleLeftPanel = vi.fn();
    useUiStore.setState({ toggleLeftPanel });
    w.render(<Workbench />);
    const notes = within(w.scope).getByLabelText('Notes');
    notes.focus();
    press(notes, 'b', { metaKey: true });
    expect(toggleLeftPanel).not.toHaveBeenCalled();
    get('canvas-root').focus();
    press(get('canvas-root'), 'b', { metaKey: true });
    expect(toggleLeftPanel).toHaveBeenCalledTimes(1);
  });

  it('Escape closes the context menu before the focused element hears it; with no menu, the element hears it', () => {
    const onClose = vi.fn();
    const nodeKeys = vi.fn();
    const node = <div key="node" data-testid="node" tabIndex={0} onKeyDown={nodeKeys} />;
    const r = w.render(<>{[<Workbench key="workbench" />, menu(onClose), node]}</>);
    get('node').focus();
    press(get('node'), 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(nodeKeys).not.toHaveBeenCalled();

    r.rerender(<>{[<Workbench key="workbench" />, node]}</>);
    press(get('node'), 'Escape');
    expect(nodeKeys).toHaveBeenCalledTimes(1);
  });

  it('Escape in the workbench closes the context menu', () => {
    const onClose = vi.fn();
    w.render(
      <>
        <Workbench />
        {menu(onClose)}
      </>,
    );
    get('canvas-root').focus();
    const e = press(get('canvas-root'), 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });
});

describe('keys outside the box', () => {
  /** A host page listener's view of the keys that reach it. */
  function hostHears(): string[] {
    const heard: string[] = [];
    const listener = (e: KeyboardEvent) => heard.push(e.key);
    document.addEventListener('keydown', listener);
    onTestFinished(() => document.removeEventListener('keydown', listener));
    return heard;
  }

  it('embed: H typed in a host field reaches no handler', () => {
    const guest = mountEmbedGuest();
    const handler = vi.fn();
    onTestFinished(guest.guest.keys.listen(handler));
    renderInGuest(<Workbench />, { session, guest });
    const hostField = inPage(document.createElement('input'));
    hostField.focus();
    press(hostField, 'h');
    expect(handler).not.toHaveBeenCalled();
    expect(session.tool.getState().mode).toBe('select');
  });

  it('website control: H typed in a field of the page reaches the handlers, which leave it to the field', () => {
    const handler = vi.fn();
    renderInSession(<Workbench />, session);
    const field = inPage(document.createElement('input'));
    onTestFinished(websiteGuest().keys.listen(handler));
    field.focus();
    press(field, 'h');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(session.tool.getState().mode).toBe('select');
  });

  it('embed: H and ⌘J pressed on the host page change nothing in the box', () => {
    const guest = mountEmbedGuest();
    renderInGuest(<Workbench />, { session, guest });
    const hostButton = inPage(document.createElement('button'));
    hostButton.focus();
    press(hostButton, 'h');
    press(hostButton, 'j', { metaKey: true });
    expect(session.tool.getState().mode).toBe('select');
    expect(useUiStore.getState().showStatusBar).toBe(true);
  });

  it('website control: H and ⌘J pressed anywhere on the page switch the tool and hide the status bar', () => {
    renderInSession(<Workbench />, session);
    const button = inPage(document.createElement('button'));
    button.focus();
    press(button, 'h');
    press(button, 'j', { metaKey: true });
    expect(session.tool.getState().mode).toBe('pan');
    expect(useUiStore.getState().showStatusBar).toBe(false);
  });

  it('embed: Escape on the host page leaves the Key and the context menu open, and the host still hears it', () => {
    useUiStore.setState({ showCanvasKey: true });
    const guest = mountEmbedGuest();
    const onClose = vi.fn();
    renderInGuest(
      <>
        <Workbench />
        <CanvasKey />
        {menu(onClose)}
      </>,
      { session, guest },
    );
    const heard = hostHears();
    const hostButton = inPage(document.createElement('button'));
    hostButton.focus();
    press(hostButton, 'Escape');
    expect(onClose).not.toHaveBeenCalled();
    expect(useUiStore.getState().showCanvasKey).toBe(true);
    expect(heard).toEqual(['Escape']);
  });

  it('embed: Escape in the box closes the context menu, and the host doesn\'t hear it', () => {
    const guest = mountEmbedGuest();
    const onClose = vi.fn();
    renderInGuest(
      <>
        <Workbench />
        {menu(onClose)}
      </>,
      { session, guest },
    );
    const heard = hostHears();
    const root = within(guest.box).getByTestId('canvas-root');
    root.focus();
    press(root, 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(heard).toEqual([]);
  });

  it('website control: Escape anywhere on the page closes the context menu', () => {
    const onClose = vi.fn();
    renderInSession(
      <>
        <Workbench />
        {menu(onClose)}
      </>,
      session,
    );
    const button = inPage(document.createElement('button'));
    button.focus();
    press(button, 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
