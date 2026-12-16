import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class RelayIdentityVerificationFailed extends Schema.TaggedError<RelayIdentityVerificationFailed>()(
  "RelayIdentityVerificationFailed",
  {
    cause: Schema.Defect(),
  },
) {}

export interface RelayVerifiedIdentity {
  readonly sub: string;
  readonly mode: string;
}

/**
 * Turns an account provider's bearer token into the relay user id. The hosted relay
 * verifies Clerk tokens; a self-hosted relay can verify another identity provider's.
 */
export class RelayIdentityVerifier extends Context.Service<
  RelayIdentityVerifier,
  {
    /** Any bearer a client or the CLI sends on account routes. */
    readonly verifyClientBearer: (
      token: string,
    ) => Effect.Effect<RelayVerifiedIdentity, RelayIdentityVerificationFailed>;
    /** The `subject_token` a client exchanges for a DPoP-bound relay access token. */
    readonly verifyExchangeSubject: (
      token: string,
    ) => Effect.Effect<RelayVerifiedIdentity, RelayIdentityVerificationFailed>;
  }
>()("t3code-relay/auth/RelayIdentityVerifier") {}
