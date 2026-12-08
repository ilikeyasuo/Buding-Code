import { createOidcAccountSession, type OidcAccountSession } from "@t3tools/client-runtime/relay";
import {
  buildOidcAuthorizationUrl,
  type OidcClientConfig,
  readOidcAuthorizationCode,
  requestOidcToken,
} from "@t3tools/shared/oidcClient";
import * as Schema from "effect/Schema";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";

import { oidcClientConfig } from "./publicConfig";

const STORAGE_KEY = "t3code.cloud.oidc-session";

export class OidcSignInCancelled extends Schema.TaggedError<OidcSignInCancelled>()(
  "OidcSignInCancelled",
  {},
) {}
export const isOidcSignInCancelled = Schema.is(OidcSignInCancelled);

/** Register this on the provider's native app next to the desktop loopback redirect. */
export function oidcRedirectUri(): string {
  const scheme = Constants.expoConfig?.scheme;
  return `${(Array.isArray(scheme) ? scheme[0] : scheme) ?? "t3code"}://oauth/callback`;
}

const toBase64Url = (base64: string) =>
  base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");

async function signInWithBrowser(config: OidcClientConfig) {
  const verifier = Array.from(Crypto.getRandomBytes(32), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const challenge = toBase64Url(
    await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
      encoding: Crypto.CryptoEncoding.BASE64,
    }),
  );
  const state = Crypto.randomUUID();
  const redirectUri = oidcRedirectUri();
  const result = await WebBrowser.openAuthSessionAsync(
    buildOidcAuthorizationUrl(config, { redirectUri, state, codeChallenge: challenge }),
    redirectUri,
  );
  if (result.type !== "success") throw new OidcSignInCancelled();
  return requestOidcToken(config, {
    grant_type: "authorization_code",
    code: readOidcAuthorizationCode(result.url, state),
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
}

async function removeStoredSession() {
  await SecureStore.deleteItemAsync(STORAGE_KEY);
}

let session: OidcAccountSession | null = null;

/** The self-hosted relay's sign-in, or null in builds that use Clerk. */
export function getOidcSession(): OidcAccountSession | null {
  const config = oidcClientConfig;
  if (config === null) return null;
  session ??= createOidcAccountSession({
    storage: {
      get: () => SecureStore.getItem(STORAGE_KEY),
      set: (value) => SecureStore.setItem(STORAGE_KEY, value),
      remove: () => void removeStoredSession(),
    },
    signIn: () => signInWithBrowser(config),
    refresh: (refreshToken) =>
      requestOidcToken(config, { grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  return session;
}
