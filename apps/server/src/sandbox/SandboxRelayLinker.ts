import {
  RelayEnvironmentLinkChallengeResponse,
  RelayEnvironmentLinkResponse,
} from "@t3tools/contracts/relay";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { relayUrlConfig } from "../cloud/publicConfig.ts";
import * as SandboxAdminBridge from "./SandboxAdminBridge.ts";

const RELAY_REQUEST_TIMEOUT = Duration.seconds(30);
const SANDBOX_INTERNAL_HTTP_ORIGIN = "http://127.0.0.1:3773";
const SANDBOX_INTERNAL_WS_ORIGIN = "ws://127.0.0.1:3773";
const SANDBOX_INTERNAL_PORT = 3773;
const MANAGED_ENDPOINT_PROVIDER_KIND = "cloudflare_tunnel" as const;

const decodeChallengeResponse = Schema.decodeUnknownEffect(RelayEnvironmentLinkChallengeResponse);
const decodeLinkResponse = Schema.decodeUnknownEffect(RelayEnvironmentLinkResponse);

export const SandboxRelayLinkErrorReason = Schema.Literals([
  "relay-unconfigured",
  "auth-required",
  "relay-request-failed",
  "admin-bridge-failed",
  "endpoint-missing",
]);
export type SandboxRelayLinkErrorReason = typeof SandboxRelayLinkErrorReason.Type;

export class SandboxRelayLinkError extends Schema.TaggedError<SandboxRelayLinkError>()(
  "SandboxRelayLinkError",
  {
    sandboxId: Schema.String,
    reason: SandboxRelayLinkErrorReason,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const isSandboxRelayLinkError = Schema.is(SandboxRelayLinkError);

export interface EnsureSandboxRelayLinkInput {
  readonly endpoint: SandboxAdminBridge.SandboxAdminEndpoint;
  readonly relayAccessToken?: string | undefined;
}

export interface SandboxRelayLinkResult {
  readonly publicUrl: string;
  readonly alreadyLinked: boolean;
}

export interface UnlinkSandboxRelayOptions {
  readonly relayAccessToken?: string | undefined;
  readonly environmentId?: string | null | undefined;
  readonly containerRunning?: boolean | undefined;
}

export class SandboxRelayLinker extends Context.Service<
  SandboxRelayLinker,
  {
    readonly ensureLinked: (
      input: EnsureSandboxRelayLinkInput,
    ) => Effect.Effect<SandboxRelayLinkResult, SandboxRelayLinkError>;
    readonly unlink: (
      endpoint: SandboxAdminBridge.SandboxAdminEndpoint,
      options?: UnlinkSandboxRelayOptions,
    ) => Effect.Effect<void>;
  }
>()("t3/sandbox/SandboxRelayLinker") {}

export function extractPublicUrlFromLinkState(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const record = state as Record<string, unknown>;
  if (record.linked !== true) return null;
  const endpoint =
    typeof record.endpoint === "object" && record.endpoint !== null
      ? (record.endpoint as Record<string, unknown>)
      : null;
  const url = endpoint?.httpBaseUrl;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const adminBridge = yield* SandboxAdminBridge.SandboxAdminBridge;
  const configuredRelayUrl = yield* Config.option(relayUrlConfig).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );

  const postRelayJson = Effect.fnUntraced(function* (
    sandboxId: string,
    relayBaseUrl: string,
    routePath: string,
    relayAccessToken: string,
    body: unknown,
  ) {
    const url = `${relayBaseUrl.replace(/\/+$/u, "")}${routePath}`;
    const request = yield* HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${relayAccessToken}`),
      HttpClientRequest.bodyJson(body),
      Effect.mapError(
        (cause) =>
          new SandboxRelayLinkError({
            sandboxId,
            reason: "relay-request-failed",
            detail: "Could not prepare relay link request.",
            cause,
          }),
      ),
    );
    return yield* Effect.scoped(
      httpClient.execute(request).pipe(
        Effect.flatMap((response) =>
          response.status >= 200 && response.status < 300
            ? response.json.pipe(
                Effect.mapError(
                  (cause) =>
                    new SandboxRelayLinkError({
                      sandboxId,
                      reason: "relay-request-failed",
                      detail: "Relay returned an invalid JSON response.",
                      cause,
                    }),
                ),
              )
            : response.text.pipe(
                Effect.orElseSucceed(() => ""),
                Effect.flatMap((text) =>
                  Effect.fail(
                    new SandboxRelayLinkError({
                      sandboxId,
                      reason: response.status === 401 ? "auth-required" : "relay-request-failed",
                      detail:
                        response.status === 401
                          ? "Sign in to your Bud Code account first to create a shared session link."
                          : `Relay link request failed with HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ""}.`,
                    }),
                  ),
                ),
              ),
        ),
      ),
    ).pipe(
      Effect.timeout(RELAY_REQUEST_TIMEOUT),
      Effect.mapError((cause) =>
        isSandboxRelayLinkError(cause)
          ? cause
          : new SandboxRelayLinkError({
              sandboxId,
              reason: "relay-request-failed",
              detail: "Relay request timed out or could not be reached.",
              cause,
            }),
      ),
    );
  });

  const ensureLinked = Effect.fn("SandboxRelayLinker.ensureLinked")(function* (
    input: EnsureSandboxRelayLinkInput,
  ) {
    const { endpoint } = input;
    const existingState = yield* adminBridge
      .getCloudLinkState(endpoint)
      .pipe(Effect.orElseSucceed(() => null));
    const existingUrl = extractPublicUrlFromLinkState(existingState);
    if (existingUrl !== null) {
      return { publicUrl: existingUrl, alreadyLinked: true } satisfies SandboxRelayLinkResult;
    }

    if (Option.isNone(configuredRelayUrl)) {
      return yield* new SandboxRelayLinkError({
        sandboxId: endpoint.sandboxId,
        reason: "relay-unconfigured",
        detail: "Self-hosted relay URL (T3CODE_RELAY_URL) is not configured.",
      });
    }
    const relayUrl = configuredRelayUrl.value;
    const relayAccessToken = input.relayAccessToken?.trim();
    if (!relayAccessToken) {
      return yield* new SandboxRelayLinkError({
        sandboxId: endpoint.sandboxId,
        reason: "auth-required",
        detail: "Sign in to your Bud Code account first to create a shared session link.",
      });
    }

    const challengeJson = yield* postRelayJson(
      endpoint.sandboxId,
      relayUrl,
      "/v1/client/environment-link-challenges",
      relayAccessToken,
      {
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      },
    );
    const challenge = yield* decodeChallengeResponse(challengeJson).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxRelayLinkError({
            sandboxId: endpoint.sandboxId,
            reason: "relay-request-failed",
            detail: "Relay returned an invalid link challenge.",
            cause,
          }),
      ),
    );

    const proof = yield* adminBridge
      .createCloudLinkProof(endpoint, {
        challenge: challenge.challenge,
        relayIssuer: relayUrl,
        endpoint: {
          httpBaseUrl: SANDBOX_INTERNAL_HTTP_ORIGIN,
          wsBaseUrl: SANDBOX_INTERNAL_WS_ORIGIN,
          providerKind: MANAGED_ENDPOINT_PROVIDER_KIND,
        },
        origin: {
          localHttpHost: "127.0.0.1",
          localHttpPort: SANDBOX_INTERNAL_PORT,
        },
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SandboxRelayLinkError({
              sandboxId: endpoint.sandboxId,
              reason: "admin-bridge-failed",
              detail: "Could not obtain link proof from shared space.",
              cause,
            }),
        ),
      );

    const linkJson = yield* postRelayJson(
      endpoint.sandboxId,
      relayUrl,
      "/v1/client/environment-links",
      relayAccessToken,
      {
        proof,
        notificationsEnabled: false,
        liveActivitiesEnabled: false,
        managedTunnelsEnabled: true,
      },
    );
    const link = yield* decodeLinkResponse(linkJson).pipe(
      Effect.mapError(
        (cause) =>
          new SandboxRelayLinkError({
            sandboxId: endpoint.sandboxId,
            reason: "relay-request-failed",
            detail: "Relay returned an invalid environment link response.",
            cause,
          }),
      ),
    );

    yield* adminBridge
      .applyCloudRelayConfig(endpoint, {
        relayUrl,
        relayIssuer: link.relayIssuer,
        cloudUserId: link.cloudUserId,
        environmentCredential: link.environmentCredential,
        cloudMintPublicKey: link.cloudMintPublicKey,
        endpointRuntime: link.endpointRuntime,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SandboxRelayLinkError({
              sandboxId: endpoint.sandboxId,
              reason: "admin-bridge-failed",
              detail: "Could not activate relay tunnel inside shared space.",
              cause,
            }),
        ),
      );

    const publicUrl = link.endpoint.httpBaseUrl;
    if (!publicUrl.startsWith("https://")) {
      return yield* new SandboxRelayLinkError({
        sandboxId: endpoint.sandboxId,
        reason: "endpoint-missing",
        detail: "Relay did not return an HTTPS public URL for the shared space.",
      });
    }

    return { publicUrl, alreadyLinked: false } satisfies SandboxRelayLinkResult;
  });

  const unlink = Effect.fn("SandboxRelayLinker.unlink")(function* (
    endpoint: SandboxAdminBridge.SandboxAdminEndpoint,
    options?: UnlinkSandboxRelayOptions,
  ) {
    const resolvedEnvironmentId =
      options?.environmentId ??
      (options?.containerRunning !== false
        ? yield* adminBridge.getEnvironmentId(endpoint).pipe(Effect.orElseSucceed(() => null))
        : null);
    if (options?.containerRunning !== false) {
      yield* adminBridge.unlinkCloud(endpoint).pipe(Effect.ignore);
    }
    const relayUrl = Option.getOrUndefined(configuredRelayUrl)?.trim().replace(/\/+$/u, "");
    const relayAccessToken = options?.relayAccessToken?.trim();
    if (!relayUrl || !relayAccessToken || !resolvedEnvironmentId) return;
    const request = HttpClientRequest.delete(
      `${relayUrl}/v1/client/environment-links/${encodeURIComponent(resolvedEnvironmentId)}`,
    ).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${relayAccessToken}`),
      HttpClientRequest.setHeader("accept", "application/json"),
    );
    yield* Effect.scoped(httpClient.execute(request)).pipe(
      Effect.timeout(RELAY_REQUEST_TIMEOUT),
      Effect.ignore,
    );
  });

  return SandboxRelayLinker.of({
    ensureLinked,
    unlink,
  });
});

export const layer = Layer.effect(SandboxRelayLinker, make);
