import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const { isTauriRuntime, open } = vi.hoisted(() => ({
  isTauriRuntime: vi.fn(() => false),
  open: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/platform/filePicker', () => ({ isTauriRuntime }));
vi.mock('@/platform/urlLauncher', () => ({
  createUrlLauncher: () => ({ open }),
}));

import { DesktopFarewellBar } from '@/components/layout/DesktopFarewellBar';

describe('DesktopFarewellBar', () => {
  beforeEach(() => {
    isTauriRuntime.mockReset();
    open.mockClear();
    isTauriRuntime.mockReturnValue(false);
  });

  it('renders nothing outside the desktop runtime', () => {
    const { container } = render(<DesktopFarewellBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the retirement copy in the desktop runtime', () => {
    isTauriRuntime.mockReturnValue(true);
    render(<DesktopFarewellBar />);
    expect(screen.getByText('The desktop app is retiring')).toBeTruthy();
    expect(
      screen.getByText(
        'This is its last update. It keeps working, but ArchCanvas continues as a web app in Chrome, Edge or Brave, and as the archcanvas CLI.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open the web app' })).toBeTruthy();
  });

  it('opens the web app in the system browser', () => {
    isTauriRuntime.mockReturnValue(true);
    render(<DesktopFarewellBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the web app' }));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('https://app.archcanvas.dev');
  });

  let setItem: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    setItem = vi.spyOn(Storage.prototype, 'setItem');
  });
  afterEach(() => {
    setItem.mockRestore();
  });

  it('dismiss hides it for this session', async () => {
    isTauriRuntime.mockReturnValue(true);
    render(<DesktopFarewellBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await vi.waitFor(() =>
      expect(screen.queryByText('The desktop app is retiring')).toBeNull(),
    );
    expect(setItem).not.toHaveBeenCalled();
  });
});
