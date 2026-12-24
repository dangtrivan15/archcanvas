import { useAuthStore } from '@/store/authStore';
import { isKeycloakConfigured } from '@/core/auth/config';

/** The status bar's sign-in: the signed-in user's name, when sign-in is configured. */
export function AccountSegment() {
  const { isAuthenticated, username } = useAuthStore();
  if (!(isAuthenticated && username && isKeycloakConfigured())) return null;
  return (
    <span className="rounded bg-indicator/10 px-1.5 py-0.5 font-mono text-foreground">
      @{username}
    </span>
  );
}
