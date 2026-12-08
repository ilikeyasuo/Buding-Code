import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Sign-in against a self-hosted relay's OIDC provider (Logto). Endpoint paths follow Logto,
 * whose issuer is `<origin>/oidc`. Every request names the relay as the RFC 8707 resource, so
 * the access token is a JWT the relay can verify.
 */
export interface OidcClientConfig {
  readonly issuer: string;
  readonly clientId: string;
  /** The relay URL; also the resource indicator registered in the provider. */
  readonly resource: string;
}

const OIDC_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

/** Shared with `t3 connect`; register it once on the provider's native app. */
export const OIDC_LOOPBACK_REDIRECT_URI = "http://127.0.0.1:34338/callback";

export function readOidcClientConfig(input: {
  readonly issuer: string | undefined;
  readonly clientId: string | undefined;
  readonly resource: string | null | undefined;
}): OidcClientConfig | null {
  const issuer = input.issuer?.trim().replace(/\/+$/u, "") ?? "";
  const clientId = input.clientId?.trim() ?? "";
  const resource = input.resource?.trim() ?? "";
  if (!issuer.startsWith("https://") || !clientId || !resource) return null;
  return { issuer, clientId, resource };
}

export function buildOidcAuthorizationUrl(
  config: OidcClientConfig,
  request: {
    readonly redirectUri: string;
    readonly state: string;
    readonly codeChallenge: string;
  },
): string {
  const url = new URL(`${config.issuer}/auth`);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", request.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", OIDC_SCOPES.join(" "));
  url.searchParams.set("state", request.state);
  url.searchParams.set("code_challenge", request.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", config.resource);
  // Logto issues a refresh token for `offline_access` only after an explicit consent prompt.
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

/** Reads the authorization code from a redirect, rejecting responses for another sign-in. */
export function readOidcAuthorizationCode(callbackUrl: string, expectedState: string): string {
  const url = new URL(callbackUrl);
  if (url.searchParams.get("state") !== expectedState) {
    throw new OidcSignInError({ reason: "This response does not belong to the active sign-in." });
  }
  const error = url.searchParams.get("error");
  if (error) {
    throw new OidcSignInError({
      reason: url.searchParams.get("error_description") ?? error,
    });
  }
  const code = url.searchParams.get("code");
  if (!code) throw new OidcSignInError({ reason: "The sign-in response has no code." });
  return code;
}

export const OidcTokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.Number,
  id_token: Schema.optional(Schema.String),
});
export type OidcTokenResponse = typeof OidcTokenResponse.Type;

const decodeTokenResponse = Schema.decodeUnknownOption(Schema.fromJsonString(OidcTokenResponse));
const decodeErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.String,
      error_description: Schema.optional(Schema.String),
    }),
  ),
);

export class OidcSignInError extends Schema.TaggedError<OidcSignInError>()("OidcSignInError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

export class OidcTokenError extends Schema.TaggedError<OidcTokenError>()("OidcTokenError", {
  status: Schema.Number,
  /** The OAuth error code; `invalid_grant` means the refresh token is no longer valid. */
  error: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
}) {
  override get message(): string {
    return this.description ?? this.error ?? `The sign-in provider answered ${this.status}.`;
  }
}

export async function requestOidcToken(
  config: OidcClientConfig,
  grant:
    | {
        readonly grant_type: "authorization_code";
        readonly code: string;
        readonly redirect_uri: string;
        readonly code_verifier: string;
      }
    | { readonly grant_type: "refresh_token"; readonly refresh_token: string },
  fetchImpl: typeof fetch = fetch,
): Promise<OidcTokenResponse> {
  const response = await fetchImpl(`${config.issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      ...grant,
      client_id: config.clientId,
      resource: config.resource,
    }).toString(),
  });
  const body = await response.text();
  if (!response.ok) {
    const error = decodeErrorBody(body);
    throw new OidcTokenError({
      status: response.status,
      error: Option.isSome(error) ? error.value.error : null,
      description: Option.isSome(error) ? (error.value.error_description ?? null) : null,
    });
  }
  const token = decodeTokenResponse(body);
  if (Option.isNone(token)) {
    throw new OidcTokenError({
      status: response.status,
      error: null,
      description: "The sign-in provider sent an unreadable token response.",
    });
  }
  return token.value;
}

export interface OidcAccount {
  readonly id: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly picture: string | null;
}

const IdTokenClaims = Schema.fromJsonString(
  Schema.Struct({
    sub: Schema.String,
    email: Schema.optional(Schema.NullOr(Schema.String)),
    name: Schema.optional(Schema.NullOr(Schema.String)),
    username: Schema.optional(Schema.NullOr(Schema.String)),
    picture: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeIdTokenClaims = Schema.decodeUnknownOption(IdTokenClaims);

function decodeBase64Url(value: string): string | null {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  try {
    const binary = atob(padded);
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

/**
 * The signed-in account from an ID token the client just received over TLS from the provider.
 * Only the relay authorizes anything, and it verifies the access token's signature itself.
 */
export function readOidcAccount(idToken: string | undefined): OidcAccount | null {
  const payload = idToken?.split(".")[1];
  const json = payload ? decodeBase64Url(payload) : null;
  if (json === null) return null;
  const claims = decodeIdTokenClaims(json);
  if (Option.isNone(claims) || !claims.value.sub) return null;
  return {
    id: claims.value.sub,
    email: claims.value.email ?? null,
    name: claims.value.name ?? claims.value.username ?? null,
    picture: claims.value.picture ?? null,
  };
}
