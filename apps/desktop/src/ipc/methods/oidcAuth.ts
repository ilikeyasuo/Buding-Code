import { OidcTokenError, OidcTokenResponse, requestOidcToken } from "@t3tools/shared/oidcClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { desktopOidcConfig, signInWithOidc } from "../../app/OidcSignIn.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

export class DesktopOidcError extends Schema.TaggedError<DesktopOidcError>()("DesktopOidcError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const requireConfig = Effect.suspend(() =>
  desktopOidcConfig === null
    ? Effect.fail(new DesktopOidcError({ detail: "This build has no self-hosted sign-in." }))
    : Effect.succeed(desktopOidcConfig),
);

const failedWith = (cause: unknown) =>
  new DesktopOidcError({
    detail: cause instanceof Error ? cause.message : "Sign-in failed. Try again.",
  });

export const oidcSignIn = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OIDC_SIGN_IN_CHANNEL,
  payload: Schema.Void,
  result: OidcTokenResponse,
  handler: Effect.fn("desktop.ipc.oidc.signIn")(function* () {
    const config = yield* requireConfig;
    const shell = yield* ElectronShell.ElectronShell;
    const windows = yield* ElectronWindow.ElectronWindow;
    const runPromise = Effect.runPromiseWith(yield* Effect.context<ElectronShell.ElectronShell>());
    const token = yield* Effect.tryPromise({
      try: () => signInWithOidc(config, (url) => runPromise(shell.openExternal(url))),
      catch: failedWith,
    });
    const window = yield* windows.currentMainOrFirst;
    if (Option.isSome(window)) yield* windows.reveal(window.value);
    return token;
  }),
});

const isOidcTokenError = Schema.is(OidcTokenError);

class RejectedRefreshToken extends Schema.TaggedError<RejectedRefreshToken>()(
  "RejectedRefreshToken",
  {},
) {}

/** Resolves null when the provider rejects the refresh token, so the renderer signs out. */
export const oidcRefresh = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OIDC_REFRESH_CHANNEL,
  payload: Schema.String.check(Schema.isMaxLength(16_384)),
  result: Schema.NullOr(OidcTokenResponse),
  handler: Effect.fn("desktop.ipc.oidc.refresh")(function* (refreshToken) {
    const config = yield* requireConfig;
    return yield* Effect.tryPromise({
      try: () =>
        requestOidcToken(config, { grant_type: "refresh_token", refresh_token: refreshToken }),
      catch: (cause) =>
        isOidcTokenError(cause) && cause.error === "invalid_grant"
          ? new RejectedRefreshToken()
          : failedWith(cause),
    }).pipe(Effect.catchTags({ RejectedRefreshToken: () => Effect.succeed(null) }));
  }),
});
