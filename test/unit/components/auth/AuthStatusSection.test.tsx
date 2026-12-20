import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { AuthStatusSection } from '@/components/auth/AuthStatusSection';
import { useAuthStore } from '@/store/authStore';
import { isKeycloakConfigured } from '@/core/auth/config';
import { NEEDS_CONNECTION, useConnectivityStore } from '@/store/connectivityStore';
import { UNKNOWN_USERNAME } from '@/core/auth/oauthFlow';

// vi.mock calls (hoisted by vitest)
vi.mock('@/core/auth/config', () => ({
  isKeycloakConfigured: vi.fn(() => true),
}));
vi.mock('@/store/authStore', () => ({
  useAuthStore: vi.fn(),
}));
const mockOpen = vi.fn().mockResolvedValue(undefined);
vi.mock('@/platform/urlLauncher', () => ({
  createUrlLauncher: vi.fn(() => ({ open: mockOpen })),
}));
vi.mock('@/core/registry/remoteRegistry', () => ({
  REGISTRY_BASE_URL: 'https://registry.archcanvas.dev',
}));

const mockUseAuthStore = vi.mocked(useAuthStore);

describe('AuthStatusSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isKeycloakConfigured).mockReturnValue(true);
  });

  it('renders nothing when Keycloak is not configured', () => {
    vi.mocked(isKeycloakConfigured).mockReturnValueOnce(false);
    mockUseAuthStore.mockReturnValue({
      isAuthenticated: false,
      isSigningIn: false,
      username: null,
      error: null,
      startSignIn: vi.fn(),
      signOut: vi.fn(),
      token: null,
      clearToken: vi.fn(),
      _hydrate: vi.fn(),
    } as any);
    const { container } = render(<AuthStatusSection />);
    expect(container).toBeEmptyDOMElement();
  });

  it('does not render "View my profile" when signed out', () => {
    mockUseAuthStore.mockReturnValue({
      isAuthenticated: false,
      isSigningIn: false,
      username: null,
      error: null,
      startSignIn: vi.fn(),
      signOut: vi.fn(),
      token: null,
      clearToken: vi.fn(),
      _hydrate: vi.fn(),
    } as any);

    render(<AuthStatusSection />);
    expect(screen.queryByText('View my profile')).not.toBeInTheDocument();
  });

  it('renders "View my profile" link when authenticated', () => {
    mockUseAuthStore.mockReturnValue({
      isAuthenticated: true,
      isSigningIn: false,
      username: 'alice',
      error: null,
      startSignIn: vi.fn(),
      signOut: vi.fn(),
      token: 'token-123',
      clearToken: vi.fn(),
      _hydrate: vi.fn(),
    } as any);

    render(<AuthStatusSection />);
    expect(screen.getByText('View my profile')).toBeInTheDocument();
  });

  it('calls urlLauncher.open with correct URL when "View my profile" is clicked', () => {
    mockUseAuthStore.mockReturnValue({
      isAuthenticated: true,
      isSigningIn: false,
      username: 'alice',
      error: null,
      startSignIn: vi.fn(),
      signOut: vi.fn(),
      token: 'token-123',
      clearToken: vi.fn(),
      _hydrate: vi.fn(),
    } as any);

    render(<AuthStatusSection />);
    fireEvent.click(screen.getByText('View my profile'));
    expect(mockOpen).toHaveBeenCalledWith('https://registry.archcanvas.dev/publishers/alice');
  });

  it('URL-encodes username in profile URL', () => {
    mockUseAuthStore.mockReturnValue({
      isAuthenticated: true,
      isSigningIn: false,
      username: 'alice+special',
      error: null,
      startSignIn: vi.fn(),
      signOut: vi.fn(),
      token: 'token-123',
      clearToken: vi.fn(),
      _hydrate: vi.fn(),
    } as any);

    render(<AuthStatusSection />);
    fireEvent.click(screen.getByText('View my profile'));
    expect(mockOpen).toHaveBeenCalledWith(
      'https://registry.archcanvas.dev/publishers/alice%2Bspecial',
    );
  });

  it('does not render "View my profile" when username is "unknown"', () => {
    mockUseAuthStore.mockReturnValue({
      isAuthenticated: true,
      isSigningIn: false,
      username: UNKNOWN_USERNAME,
      error: null,
      startSignIn: vi.fn(),
      signOut: vi.fn(),
      token: 'token-123',
      clearToken: vi.fn(),
      _hydrate: vi.fn(),
    } as any);

    render(<AuthStatusSection />);
    expect(screen.queryByText('View my profile')).not.toBeInTheDocument();
  });
});

describe('AuthStatusSection offline', () => {
  const signedOut = (startSignIn = vi.fn()) =>
    mockUseAuthStore.mockReturnValue({
      isAuthenticated: false, isSigningIn: false, username: null, error: null,
      startSignIn, signOut: vi.fn(), token: null, clearToken: vi.fn(), _hydrate: vi.fn(),
    } as any);
  afterEach(() => useConnectivityStore.setState({ online: true }));

  it('disables sign-in with "Needs a connection" and starts nothing', () => {
    const startSignIn = vi.fn();
    signedOut(startSignIn);
    useConnectivityStore.setState({ online: false });
    render(<AuthStatusSection />);
    const button = screen.getByRole('button', { name: 'Sign in with GitHub' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(NEEDS_CONNECTION);
    expect(screen.getByText(NEEDS_CONNECTION)).toBeTruthy();
    fireEvent.click(button);
    expect(startSignIn).not.toHaveBeenCalled();
  });

  it('is enabled online, and again when the connection returns', () => {
    signedOut();
    useConnectivityStore.setState({ online: false });
    render(<AuthStatusSection />);
    act(() => useConnectivityStore.setState({ online: true }));
    expect((screen.getByRole('button', { name: 'Sign in with GitHub' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(NEEDS_CONNECTION)).toBeNull();
  });
});
