import { useAuth as useClerkAuth, useUser as useClerkUser } from "@clerk/expo";
import { useSyncExternalStore } from "react";

import { getOidcSession } from "./oidcSession";

/**
 * The slice of Clerk the app's account UI uses. Builds for a self-hosted relay answer it from
 * their OIDC session instead, so call sites stay the same for both.
 */
export interface CloudAuth {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean | undefined;
  readonly userId: string | null | undefined;
  getToken(options?: {
    readonly template?: string;
    readonly skipCache?: boolean;
  }): Promise<string | null>;
}

export interface CloudUser {
  readonly user:
    | { readonly primaryEmailAddress: { readonly emailAddress: string } | null }
    | null
    | undefined;
}

const oidcSession = getOidcSession();
const noAccount = () => null;
const subscribeNever = () => () => {};

/** The signed-in OIDC account, or null when signed out or in Clerk builds. */
export function useOidcAccount() {
  return useSyncExternalStore(
    oidcSession?.subscribe ?? subscribeNever,
    oidcSession?.getAccount ?? noAccount,
  );
}

function useOidcAuth(): CloudAuth {
  const account = useOidcAccount();
  return {
    isLoaded: true,
    isSignedIn: account !== null,
    userId: account?.id ?? null,
    getToken: async () => (oidcSession === null ? null : await oidcSession.getAccessToken()),
  };
}

function useOidcUser(): CloudUser {
  const account = useOidcAccount();
  return {
    user:
      account === null
        ? null
        : {
            primaryEmailAddress: account.email === null ? null : { emailAddress: account.email },
          },
  };
}

export const useAuth: (options?: { readonly treatPendingAsSignedOut?: boolean }) => CloudAuth =
  oidcSession === null ? useClerkAuth : useOidcAuth;

export const useUser: () => CloudUser = oidcSession === null ? useClerkUser : useOidcUser;
