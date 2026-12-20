import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import { OfflineNote } from '@/components/layout/OfflineNote';
import { AppUpdatedBanner } from '@/components/layout/AppUpdatedBanner';
import { useConnectivityStore } from '@/store/connectivityStore';

const SAVED_AT = '2026-12-01T09:30:00.000Z';
const DATE = new Date(SAVED_AT).toLocaleDateString();

const set = (patch: Partial<ReturnType<typeof useConnectivityStore.getState>>) =>
  act(() => void useConnectivityStore.setState(patch));

afterEach(() => {
  cleanup();
  useConnectivityStore.setState({ online: true, startedFromCache: null, updateWaiting: false });
});

describe('OfflineNote', () => {
  it('renders nothing when the page came from the network', () => {
    set({ online: false, startedFromCache: null });
    render(<OfflineNote />);
    expect(screen.queryByText(/Offline/)).toBeNull();
  });

  it('says so, with the date the saved copy was built, when it started from the cache and is offline', () => {
    set({ online: false, startedFromCache: { savedAt: SAVED_AT } });
    render(<OfflineNote />);
    expect(screen.getByText(`Offline — using ArchCanvas as saved on ${DATE}.`)).toBeTruthy();
  });

  it('is plain text with no button', () => {
    set({ online: false, startedFromCache: { savedAt: SAVED_AT } });
    render(<OfflineNote />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  // A slow page load also falls back to the cache while online: "Offline" would be false.
  it('says nothing when the page started from the cache but the browser is online', () => {
    set({ online: true, startedFromCache: { savedAt: SAVED_AT } });
    render(<OfflineNote />);
    expect(screen.queryByText(/Offline/)).toBeNull();
  });

  it('follows the connection without a reload', () => {
    set({ online: false, startedFromCache: { savedAt: SAVED_AT } });
    render(<OfflineNote />);
    expect(screen.getByText(/^Offline/)).toBeTruthy();
    set({ online: true });
    expect(screen.queryByText(/^Offline/)).toBeNull();
  });
});

describe('AppUpdatedBanner for a waiting update', () => {
  it('shows nothing by default', () => {
    render(<AppUpdatedBanner />);
    expect(screen.queryByText(/newer version/i)).toBeNull();
  });

  it('shows when a newer version is waiting, and can be dismissed', () => {
    set({ updateWaiting: true });
    render(<AppUpdatedBanner />);
    expect(screen.getByText(/A newer version of ArchCanvas is ready/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/A newer version of ArchCanvas is ready/)).toBeNull();
  });
});
