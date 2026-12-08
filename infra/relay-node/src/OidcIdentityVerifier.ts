import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

import * as RelayIdentityVerifier from "t3code-relay/src/auth/RelayIdentityVerifier.ts";

export interface OidcVerifierSettings {
  readonly issuer: string;
  readonly audience: string;
  /** Tests pass a local key set; production fetches and caches the issuer's JWKS. */
  readonly keys: JWTVerifyGetKey | URL;
}

/**
 * Verifies access tokens from a standards OIDC provider (Logto in the reference
 * deployment). Only JWT access tokens carry an audience, so clients must request the
 * relay's API resource; opaque tokens fail here.
 */
export const make = (settings: OidcVerifierSettings) => {
  const keys = settings.keys instanceof URL ? createRemoteJWKSet(settings.keys) : settings.keys;
  const verify = Effect.fn("RelayNode.OidcIdentityVerifier.verify")((token: string) =>
    Effect.tryPromise({
      try: () =>
        jwtVerify(token, keys, {
          issuer: settings.issuer,
          audience: settings.audience,
          clockTolerance: 30,
        }),
      catch: (cause) => new RelayIdentityVerifier.RelayIdentityVerificationFailed({ cause }),
    }).pipe(
      Effect.flatMap(({ payload }) =>
        typeof payload.sub === "string" && payload.sub.length > 0
          ? Effect.succeed({ sub: payload.sub, mode: "oidc_bearer" })
          : Effect.fail(
              new RelayIdentityVerifier.RelayIdentityVerificationFailed({
                cause: "missing_subject",
              }),
            ),
      ),
    ),
  );
  return RelayIdentityVerifier.RelayIdentityVerifier.of({
    verifyClientBearer: verify,
    verifyExchangeSubject: verify,
  });
};

export const layer = (settings: OidcVerifierSettings) =>
  Layer.succeed(RelayIdentityVerifier.RelayIdentityVerifier, make(settings));
