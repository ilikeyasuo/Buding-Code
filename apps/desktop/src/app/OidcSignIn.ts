// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Native loopback listener with a bounded lifetime, like CodexAuthCallback.
import * as NodeHttp from "node:http";

import {
  buildOidcAuthorizationUrl,
  OIDC_LOOPBACK_REDIRECT_URI,
  OidcSignInError,
  type OidcClientConfig,
  readOidcAuthorizationCode,
  readOidcClientConfig,
  requestOidcToken,
} from "@t3tools/shared/oidcClient";

declare const __T3CODE_BUILD_OIDC_ISSUER__: string | undefined;
declare const __T3CODE_BUILD_OIDC_CLIENT_ID__: string | undefined;
declare const __T3CODE_BUILD_RELAY_URL__: string | undefined;

/** Built into self-hosted relay builds; null in builds that use T3 Connect's Clerk sign-in. */
export const desktopOidcConfig: OidcClientConfig | null = readOidcClientConfig({
  issuer: typeof __T3CODE_BUILD_OIDC_ISSUER__ === "undefined" ? "" : __T3CODE_BUILD_OIDC_ISSUER__,
  clientId:
    typeof __T3CODE_BUILD_OIDC_CLIENT_ID__ === "undefined" ? "" : __T3CODE_BUILD_OIDC_CLIENT_ID__,
  resource: typeof __T3CODE_BUILD_RELAY_URL__ === "undefined" ? "" : __T3CODE_BUILD_RELAY_URL__,
});

const SIGN_IN_TIMEOUT_MS = 300_000;

const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

async function makePkce() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  return { verifier, challenge, state: base64Url(crypto.getRandomValues(new Uint8Array(24))) };
}

const COMPLETE_PAGE =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Bud Code</title><style>body{font-family:system-ui;display:grid;place-items:center;min-height:90vh;margin:0}main{max-width:360px;padding:32px}h1{font-size:24px}p{line-height:1.6;opacity:.7}</style></head><body><main><h1>Return to Bud Code</h1><p>You are signed in. You can close this tab.</p></main></body></html>';

let active: AbortController | null = null;

/**
 * Signs in through the system browser and a loopback redirect (RFC 8252). The main process
 * runs the exchange so the provider needs no CORS entry for the app's custom-scheme origin.
 * Starting again cancels a sign-in left open in the browser.
 */
export async function signInWithOidc(
  config: OidcClientConfig,
  openBrowser: (url: string) => Promise<boolean>,
) {
  active?.abort();
  const abort = new AbortController();
  active = abort;
  const pkce = await makePkce();
  const redirect = new URL(OIDC_LOOPBACK_REDIRECT_URI);
  const callback = Promise.withResolvers<string>();
  void callback.promise.catch(() => undefined);
  const server = NodeHttp.createServer((incoming, response) => {
    const url = new URL(incoming.url ?? "/", redirect);
    if (incoming.method !== "GET" || url.pathname !== redirect.pathname) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader(
      "content-security-policy",
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(COMPLETE_PAGE);
    callback.resolve(url.toString());
  });
  const cancelled = () => callback.reject(new OidcSignInError({ reason: "Sign-in cancelled." }));
  abort.signal.addEventListener("abort", cancelled, { once: true });
  const timer = setTimeout(() => abort.abort(), SIGN_IN_TIMEOUT_MS);
  timer.unref();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", () =>
        reject(
          new OidcSignInError({
            reason: `Port ${redirect.port} is in use, so sign-in cannot receive its response. Finish or close the other sign-in (for example \`t3 connect\`) and try again.`,
          }),
        ),
      );
      server.listen(Number(redirect.port), redirect.hostname, resolve);
    });
    const authorizationUrl = buildOidcAuthorizationUrl(config, {
      redirectUri: OIDC_LOOPBACK_REDIRECT_URI,
      state: pkce.state,
      codeChallenge: pkce.challenge,
    });
    const opened = await Promise.race([openBrowser(authorizationUrl), callback.promise]);
    if (!opened) throw new OidcSignInError({ reason: "Could not open your browser to sign in." });
    const code = readOidcAuthorizationCode(await callback.promise, pkce.state);
    return await requestOidcToken(config, {
      grant_type: "authorization_code",
      code,
      redirect_uri: OIDC_LOOPBACK_REDIRECT_URI,
      code_verifier: pkce.verifier,
    });
  } finally {
    clearTimeout(timer);
    abort.signal.removeEventListener("abort", cancelled);
    if (active === abort) active = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
