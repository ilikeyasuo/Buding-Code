import { useAuth as useClerkAuth, useClerk as useClerkInstance } from "@clerk/react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import { msg, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { toastManager } from "../components/ui/toast";
import type { MessageResolver } from "../i18n/messages";
import { type AccountProfileOptions, openAccountProfile } from "./oidc/accountProfile";
import { getOidcSession, oidcAuthEnabled } from "./oidc/oidcSession";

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

export interface CloudAuthClient {
  readonly status: string;
  openSignIn(props?: {
    readonly forceRedirectUrl?: string;
    readonly signUpForceRedirectUrl?: string;
  }): void;
  openUserProfile(props?: AccountProfileOptions): void;
  signOut(options?: { readonly redirectUrl?: string }): Promise<unknown>;
}

function useOidcAuth(): CloudAuth {
  const session = getOidcSession();
  const account = useSyncExternalStore(session.subscribe, session.getAccount);
  return {
    isLoaded: true,
    isSignedIn: account !== null,
    userId: account?.id ?? null,
    getToken: () => session.getAccessToken(),
  };
}

async function startOidcSignIn(m: MessageResolver) {
  const result = await settlePromise(() => getOidcSession().signIn());
  if (result._tag === "Success") return;
  const error = Cause.squash(result.cause);
  toastManager.add({
    type: "error",
    title: m(msg("Sign-in did not finish")),
    description: error instanceof Error ? error.message : undefined,
  });
}

function useOidcClient(): CloudAuthClient {
  const m = useMessages();
  return {
    status: "ready",
    openSignIn: () => void startOidcSignIn(m),
    openUserProfile: openAccountProfile,
    signOut: async () => getOidcSession().signOut(),
  };
}

export const useAuth: (options?: { readonly treatPendingAsSignedOut?: boolean }) => CloudAuth =
  oidcAuthEnabled ? useOidcAuth : useClerkAuth;

export const useClerk: () => CloudAuthClient = oidcAuthEnabled ? useOidcClient : useClerkInstance;
