import {
  type OidcAccount,
  type OidcTokenResponse,
  OidcSignInError,
  OidcTokenError,
  readOidcAccount,
} from "@t3tools/shared/oidcClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { CloudAccountSource } from "./cloudAccountService.ts";

/** Refresh this long before expiry so a token never expires on its way to the relay. */
const REFRESH_MARGIN_MS = 60_000;

const StoredSession = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.NullOr(Schema.String),
  expiresAtMs: Schema.Number,
  account: Schema.Struct({
    id: Schema.String,
    email: Schema.NullOr(Schema.String),
    name: Schema.NullOr(Schema.String),
    picture: Schema.NullOr(Schema.String),
  }),
});
type StoredSession = typeof StoredSession.Type;
const isOidcTokenError = Schema.is(OidcTokenError);
const decodeStoredSession = Schema.decodeUnknownOption(Schema.fromJsonString(StoredSession));

export interface OidcSessionStorage {
  readonly get: () => string | null;
  readonly set: (value: string) => void;
  readonly remove: () => void;
}

export interface OidcAccountSessionOptions {
  readonly storage: OidcSessionStorage;
  /** Runs the provider's sign-in and returns its token response. */
  readonly signIn: () => Promise<OidcTokenResponse>;
  readonly refresh: (refreshToken: string) => Promise<OidcTokenResponse>;
  readonly now?: () => number;
}

export interface OidcAccountSession {
  readonly getAccount: () => OidcAccount | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly signIn: () => Promise<OidcAccount>;
  readonly signOut: () => void;
  /** A current access token for the relay, or null when signed out. */
  readonly getAccessToken: () => Promise<string | null>;
  /** Feeds the cloud account service the way a Clerk instance would. */
  readonly accountSource: CloudAccountSource;
}

export function createOidcAccountSession(options: OidcAccountSessionOptions): OidcAccountSession {
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  const stored = options.storage.get();
  let session: StoredSession | null =
    stored === null ? null : Option.getOrNull(decodeStoredSession(stored));
  let refreshing: Promise<string | null> | null = null;

  const update = (next: StoredSession | null) => {
    const accountChanged = session?.account.id !== next?.account.id;
    session = next;
    if (next === null) options.storage.remove();
    else options.storage.set(JSON.stringify(next));
    if (accountChanged) for (const listener of listeners) listener();
  };

  const fromTokenResponse = (
    token: OidcTokenResponse,
    previous: StoredSession | null,
  ): StoredSession => {
    const account = readOidcAccount(token.id_token) ?? previous?.account ?? null;
    if (account === null) {
      throw new OidcSignInError({ reason: "The sign-in provider did not identify the account." });
    }
    return {
      accessToken: token.access_token,
      // Providers rotate refresh tokens; keep the old one when the response carries none.
      refreshToken: token.refresh_token ?? previous?.refreshToken ?? null,
      expiresAtMs: now() + token.expires_in * 1_000,
      account,
    };
  };

  const refresh = async (current: StoredSession): Promise<string | null> => {
    if (current.refreshToken === null) {
      update(null);
      return null;
    }
    const token = await options.refresh(current.refreshToken).catch((error: unknown) => {
      // A rejected refresh token ends the session; anything else is retried on the next read.
      if (isOidcTokenError(error) && error.error === "invalid_grant") return null;
      throw error;
    });
    if (session !== current) return session?.accessToken ?? null;
    if (token === null) {
      update(null);
      return null;
    }
    const next = fromTokenResponse(token, current);
    update(next);
    return next.accessToken;
  };

  return {
    getAccount: () => session?.account ?? null,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signIn: async () => {
      const next = fromTokenResponse(await options.signIn(), null);
      update(next);
      return next.account;
    },
    signOut: () => update(null),
    getAccessToken: async () => {
      const current = session;
      if (current === null) return null;
      if (current.expiresAtMs - REFRESH_MARGIN_MS > now()) return current.accessToken;
      refreshing ??= refresh(current).finally(() => {
        refreshing = null;
      });
      return refreshing;
    },
    accountSource: {
      addListener: (listener) => {
        const emit = () => {
          const account = session?.account ?? null;
          listener({ client: { id: "oidc" }, user: account === null ? null : { id: account.id } });
        };
        listeners.add(emit);
        emit();
        return () => listeners.delete(emit);
      },
    },
  };
}
