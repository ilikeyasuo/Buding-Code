import { createOidcAccountSession, type OidcAccountSession } from "@t3tools/client-runtime/relay";
import { OidcSignInError, OidcTokenError } from "@t3tools/shared/oidcClient";

const STORAGE_KEY = "t3code:oidc-session:v1";

/** Self-hosted relay builds sign in through their own OIDC provider instead of Clerk. */
export const oidcAuthEnabled = Boolean(
  (import.meta.env.VITE_T3CODE_OIDC_ISSUER as string | undefined)?.trim(),
);

let session: OidcAccountSession | null = null;

/** Desktop runs the browser sign-in and token requests in its main process. */
export function getOidcSession(): OidcAccountSession {
  session ??= createOidcAccountSession({
    storage: {
      get: () => window.localStorage.getItem(STORAGE_KEY),
      set: (value) => window.localStorage.setItem(STORAGE_KEY, value),
      remove: () => window.localStorage.removeItem(STORAGE_KEY),
    },
    signIn: () => {
      const signIn = window.desktopBridge?.oidcSignIn;
      if (!signIn) {
        throw new OidcSignInError({ reason: "Sign-in is only available in the desktop app." });
      }
      return signIn();
    },
    refresh: async (refreshToken) => {
      const refresh = window.desktopBridge?.oidcRefresh;
      if (!refresh) {
        throw new OidcSignInError({ reason: "Sign-in is only available in the desktop app." });
      }
      const token = await refresh(refreshToken);
      if (token === null) {
        throw new OidcTokenError({ status: 400, error: "invalid_grant", description: null });
      }
      return token;
    },
  });
  return session;
}
