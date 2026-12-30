import { useAuth } from "@clerk/chrome-extension";
import { CLERK_PUBLISHABLE_KEY, DEV_SECRET } from "@/lib/env";

export type Session = {
  isLoaded: boolean;
  /** Who is signed in, so that one account can be told from the next. Null is nobody. */
  userId: string | null;
  getToken: () => Promise<string | null>;
};

function useClerkSession(): Session {
  const { isLoaded, userId, getToken } = useAuth();
  return {
    isLoaded,
    userId: userId ?? null,
    getToken: () => getToken(),
  };
}

/**
 * Local dev against a server with no Clerk keys. The shared secret rides in a
 * header instead; the server ignores it outside development.
 */
function useDevSession(): Session {
  return {
    isLoaded: true,
    userId: DEV_SECRET ? "dev" : null,
    getToken: async () => null,
  };
}

/**
 * Picked once at build time from a constant, so the hook identity never changes
 * between renders — conditional hooks are only a problem when the condition is.
 */
export const useSession: () => Session = CLERK_PUBLISHABLE_KEY
  ? useClerkSession
  : useDevSession;
