import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { CommunityBrowser } from '@/components/registry/CommunityBrowser';
import { useCommunityBrowserStore } from '@/store/communityBrowserStore';
import { NEEDS_CONNECTION, useConnectivityStore } from '@/store/connectivityStore';

const loadNamespaces = vi.fn(async () => {});
const loadTags = vi.fn(async () => {});
const initFromUrl = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  useCommunityBrowserStore.setState({
    loadNamespaces, loadTags, initFromUrl, results: [], loading: false, error: null, selectedKey: null,
  } as never);
  useConnectivityStore.setState({ online: true });
});
afterEach(() => {
  cleanup();
  useConnectivityStore.setState({ online: true });
});

describe('CommunityBrowser offline', () => {
  it('online: shows the search and loads its lists', () => {
    render(<CommunityBrowser />);
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.queryByTestId('community-needs-connection')).toBeNull();
    expect(loadNamespaces).toHaveBeenCalledTimes(1);
    expect(loadTags).toHaveBeenCalledTimes(1);
  });

  it('offline: says "Needs a connection", offers no search and makes no request', () => {
    useConnectivityStore.setState({ online: false });
    render(<CommunityBrowser />);
    expect(screen.getByTestId('community-needs-connection').textContent).toBe(NEEDS_CONNECTION);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(loadNamespaces).not.toHaveBeenCalled();
    expect(loadTags).not.toHaveBeenCalled();
  });

  it('back online: the search returns and the lists load, without a reload', () => {
    useConnectivityStore.setState({ online: false });
    render(<CommunityBrowser />);
    act(() => useConnectivityStore.setState({ online: true }));
    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.queryByTestId('community-needs-connection')).toBeNull();
    expect(loadNamespaces).toHaveBeenCalledTimes(1);
  });
});
