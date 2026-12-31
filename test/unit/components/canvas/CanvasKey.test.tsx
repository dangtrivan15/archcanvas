import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, within, fireEvent } from '@testing-library/react';
import { CanvasKey } from '@/components/canvas/CanvasKey';
import { useUiStore } from '@/store/uiStore';

const initial = useUiStore.getState();

beforeEach(() => {
  useUiStore.setState(initial, true);
});

const rowsOf = (list: string) =>
  within(screen.getByRole('list', { name: list }))
    .getAllByRole('listitem')
    .map((row) => row.textContent);

function renderOpen(toggle = vi.fn()) {
  useUiStore.setState({ showCanvasKey: true, toggleCanvasKey: toggle });
  render(<CanvasKey />);
  return toggle;
}

function pressEscape(target: Element = document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe('CanvasKey', () => {
  it('renders nothing while showCanvasKey is false', () => {
    useUiStore.setState({ showCanvasKey: false });
    const { container } = render(<CanvasKey />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lists the five outline meanings in order', () => {
    renderOpen();
    expect(rowsOf('Outlines')).toEqual([
      'Runs code',
      'Keeps data',
      'Carries messages',
      'Where requests come in',
      'Holds other nodes',
    ]);
  });

  it("draws each outline with the canvas's own shape class", () => {
    renderOpen();
    const glyphs = within(screen.getByRole('list', { name: 'Outlines' }))
      .getAllByRole('listitem')
      .map((row) => row.querySelector('[aria-hidden="true"] .arch-node')?.className);
    expect(glyphs).toEqual([
      'arch-node node-shape-rectangle',
      'arch-node node-shape-cylinder',
      'arch-node node-shape-pipe',
      'arch-node node-shape-stadium',
      'arch-node node-shape-container',
    ]);
  });

  it('runs its sections Outlines, Zones, Cloud mark, Namespace colors', () => {
    renderOpen();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Outlines', 'Zones', 'Cloud mark', 'Namespace colors']);
  });

  it('draws the two frame lines with the real frame classes', () => {
    renderOpen();
    expect(rowsOf('Zones')).toEqual(['Trust boundary: sets a trust level', 'Zone: groups']);
    const glyphs = within(screen.getByRole('list', { name: 'Zones' })).getAllByRole('listitem')
      .map((row) => row.querySelector('[aria-hidden="true"] .zone-frame')?.className);
    expect(glyphs).toEqual(['zone-frame zone-frame-trust', 'zone-frame zone-frame-group']);
  });

  it('shows the cloud mark row with both cloud glyphs', () => {
    renderOpen();
    expect(rowsOf('Cloud mark')).toEqual([
      "On a zone: runs on someone else's infrastructure (cloud account, vendor)",
    ]);
    const row = within(screen.getByRole('list', { name: 'Cloud mark' })).getByRole('listitem');
    expect(row.querySelector('svg.lucide-cloud')).not.toBeNull();
    expect(row.querySelector('svg.lucide-cloud-cog')).not.toBeNull();
  });

  it('lists the nine namespace labels', () => {
    renderOpen();
    expect(rowsOf('Namespace colors')).toEqual([
      'Compute',
      'Data',
      'Messaging',
      'Network',
      'Client',
      'Integration',
      'Security',
      'Observability',
      'AI',
    ]);
  });

  it('the close button calls toggleCanvasKey', () => {
    const toggle = renderOpen();
    fireEvent.click(screen.getByRole('button', { name: 'Close key' }));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  describe('Escape', () => {
    it('closes it, and marks the key handled so the canvas leaves the selection alone', () => {
      useUiStore.setState({ showCanvasKey: true });
      render(<CanvasKey />);
      const event = pressEscape();
      expect(useUiStore.getState().showCanvasKey).toBe(false);
      expect(event.defaultPrevented).toBe(true);
    });

    it('is left alone while the Key is closed', () => {
      useUiStore.setState({ showCanvasKey: false });
      render(<CanvasKey />);
      const event = pressEscape();
      expect(event.defaultPrevented).toBe(false);
    });

    it('that something else already handled leaves the Key open', () => {
      const toggle = renderOpen();
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      event.preventDefault();
      document.body.dispatchEvent(event);
      expect(toggle).not.toHaveBeenCalled();
    });

    /** A focusable element, in the page, with these attributes. */
    const control = (tag: string, attributes: Record<string, string>) => {
      const el = document.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
      document.body.appendChild(el);
      return el;
    };

    it.each([
      ['a listbox', () => control('div', { role: 'listbox', tabindex: '0' })],
      ['a checkbox', () => control('button', { role: 'checkbox' })],
    ])('from %s, which has no Escape of its own, closes the Key', (_name, make) => {
      const toggle = renderOpen();
      const el = make();
      el.focus();
      const event = pressEscape(el);
      el.remove();
      expect(toggle).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
    });

    it.each([
      ['a select', () => control('select', {})],
      ['a combobox', () => control('div', { role: 'combobox', tabindex: '0' })],
    ])('from %s, which uses Escape itself, leaves the Key open', (_name, make) => {
      const toggle = renderOpen();
      const el = make();
      el.focus();
      const event = pressEscape(el);
      el.remove();
      expect(toggle).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it('typed in a text field leaves the Key open', () => {
      const toggle = renderOpen();
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();
      const event = pressEscape(input);
      input.remove();
      expect(toggle).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });
  });
});
