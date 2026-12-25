import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type AuthClientSession,
  type AuthGrantScope,
  type AuthModelPolicy,
  type AuthSessionUpdateModelPolicyResult,
} from "@t3tools/contracts/auth";
import { AuthPairingCredentialResult } from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import type {
  RelayEnvironmentConfigRequest,
  RelayLinkProofRequest,
} from "@t3tools/contracts/relay";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import type {
  SandboxId,
  SandboxImportConversationInput,
  SandboxImportConversationResult,
} from "@t3tools/contracts/sandbox";
import type { UsageSummary, UsageSummaryInput } from "@t3tools/contracts/usage";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as RpcClient from "effect/rpc/RpcClient";
import type * as RpcClientError from "effect/rpc/RpcClientError";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

const ADMIN_BRIDGE_TIMEOUT = Duration.seconds(15);
const CLOUD_LINK_BRIDGE_TIMEOUT = Duration.seconds(60);
const READINESS_DEFAULT_TIMEOUT_MS = 15_000;
const READINESS_DEFAULT_POLL_INTERVAL_MS = 200;
const READINESS_MAX_POLL_INTERVAL_MS = 1_000;
const READINESS_PROBE_TIMEOUT = Duration.seconds(2);
const READINESS_PATH = "/.well-known/t3/environment";
const DEFAULT_ANTIGRAVITY_INSTANCE_ID = ProviderInstanceId.make("antigravity");
const ANTIGRAVITY_DRIVER_KIND = ProviderDriverKind.make("antigravity");
const REUSABLE_DEV_SESSION_PREFIX = "dev-auth-";
const SANDBOX_ADMIN_SESSION_PREFIX = "sandbox-admin-";
const SANDBOX_ADMIN_SUBJECT = "sandbox-admin";
const COLLABORATOR_SUBJECT = "collaborator";
const CLOUD_CONNECT_SUBJECT = "cloud-connect";
const DESKTOP_BOOTSTRAP_SUBJECT = "desktop-bootstrap";

const RevokeClientResponse = Schema.Struct({
  revoked: Schema.Boolean,
});
const decodePairingCredentialResult = Schema.decodeUnknownEffect(
  Schema.toCodecJson(AuthPairingCredentialResult),
);
const decodeRevokeClientResponse = Schema.decodeUnknownEffect(RevokeClientResponse);

const SAFE_BRIDGE_SOCKET_ERROR_TAGS = new Set([
  "SocketReadError",
  "SocketWriteError",
  "SocketOpenError",
  "SocketUpgradeError",
  "SocketCloseError",
]);

// Omit raw HTTP/WS error objects from tagged errors so Authorization headers never serialize into logs or RPC responses.
function sanitizeBridgeErrorDetail(error: unknown): string {
  if (Schema.isSchemaError(error)) return "invalid response payload";
  if (typeof error === "object" && error !== null && "_tag" in error) {
    const tag = error._tag;
    if (tag === "TimeoutError") return "request timed out";
    if (tag === "HttpClientError") return "http transport error";
    if (tag === "RpcClientError") return "rpc transport error";
    if (typeof tag === "string" && SAFE_BRIDGE_SOCKET_ERROR_TAGS.has(tag)) {
      return "socket transport error";
    }
  }
  return "transport error";
}

export class SandboxAdminBridgeError extends Schema.TaggedError<SandboxAdminBridgeError>()(
  "SandboxAdminBridgeError",
  {
    sandboxId: Schema.String,
    operation: Schema.String,
    statusCode: Schema.optional(Schema.Number),
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    const status = this.statusCode !== undefined ? ` (HTTP ${this.statusCode})` : "";
    const detail = this.detail !== undefined ? `: ${this.detail}` : "";
    return `Sandbox admin bridge "${this.operation}" failed for sandbox "${this.sandboxId}"${status}${detail}.`;
  }
}

const isSandboxAdminBridgeError = Schema.is(SandboxAdminBridgeError);

export interface SandboxAdminEndpoint {
  readonly sandboxId: SandboxId;
  readonly loopbackPort: number;
  readonly adminToken: string;
}

export interface CreateSandboxCollaboratorPairingInput {
  readonly label?: string;
  readonly scopes: ReadonlyArray<AuthGrantScope>;
  readonly modelPolicy: AuthModelPolicy;
  readonly maxSessionExpiresAt?: DateTime.Utc | null;
  readonly ttlMinutes?: number;
  readonly reusable?: boolean;
}

export interface WaitForSandboxReadyOptions {
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export class SandboxAdminBridge extends Context.Service<
  SandboxAdminBridge,
  {
    readonly waitForReady: (
      endpoint: Pick<SandboxAdminEndpoint, "sandboxId" | "loopbackPort">,
      options?: WaitForSandboxReadyOptions,
    ) => Effect.Effect<void, SandboxAdminBridgeError>;
    readonly setDisplayName: (
      endpoint: SandboxAdminEndpoint,
      name: string,
    ) => Effect.Effect<void, SandboxAdminBridgeError>;
    readonly refreshProviders: (
      endpoint: SandboxAdminEndpoint,
      options?: { readonly refreshModels?: boolean },
    ) => Effect.Effect<void, SandboxAdminBridgeError>;
    readonly logoutAntigravity: (
      endpoint: SandboxAdminEndpoint,
      instanceId?: ProviderInstanceId,
    ) => Effect.Effect<void, SandboxAdminBridgeError>;
    readonly createCollaboratorPairingCredential: (
      endpoint: SandboxAdminEndpoint,
      input: CreateSandboxCollaboratorPairingInput,
    ) => Effect.Effect<AuthPairingCredentialResult, SandboxAdminBridgeError>;
    readonly listCollaboratorSessions: (
      endpoint: SandboxAdminEndpoint,
    ) => Effect.Effect<ReadonlyArray<AuthClientSession>, SandboxAdminBridgeError>;
    readonly listActivePairingLinkIds: (
      endpoint: SandboxAdminEndpoint,
    ) => Effect.Effect<ReadonlyArray<string>, SandboxAdminBridgeError>;
    readonly revokePairingLink: (
      endpoint: SandboxAdminEndpoint,
      pairingLinkId: string,
    ) => Effect.Effect<boolean, SandboxAdminBridgeError>;
    readonly updateCollaboratorModelPolicy: (
      endpoint: SandboxAdminEndpoint,
      input: {
        readonly sessionId: AuthSessionId;
        readonly modelPolicy: AuthModelPolicy | null;
      },
    ) => Effect.Effect<AuthSessionUpdateModelPolicyResult, SandboxAdminBridgeError>;
    readonly revokeCollaboratorSession: (
      endpoint: SandboxAdminEndpoint,
      sessionId: AuthSessionId,
    ) => Effect.Effect<boolean, SandboxAdminBridgeError>;
    readonly getUsageSummary: (
      endpoint: SandboxAdminEndpoint,
      input: UsageSummaryInput,
    ) => Effect.Effect<UsageSummary, SandboxAdminBridgeError>;
    readonly getEnvironmentId: (
      endpoint: Pick<SandboxAdminEndpoint, "sandboxId" | "loopbackPort">,
    ) => Effect.Effect<string | null>;
    readonly getCloudLinkState: (
      endpoint: SandboxAdminEndpoint,
    ) => Effect.Effect<unknown, SandboxAdminBridgeError>;
    readonly createCloudLinkProof: (
      endpoint: SandboxAdminEndpoint,
      payload: RelayLinkProofRequest,
    ) => Effect.Effect<string, SandboxAdminBridgeError>;
    readonly applyCloudRelayConfig: (
      endpoint: SandboxAdminEndpoint,
      payload: RelayEnvironmentConfigRequest,
    ) => Effect.Effect<unknown, SandboxAdminBridgeError>;
    readonly unlinkCloud: (
      endpoint: SandboxAdminEndpoint,
    ) => Effect.Effect<void, SandboxAdminBridgeError>;
    readonly importConversation: (
      endpoint: SandboxAdminEndpoint,
      input: SandboxImportConversationInput,
    ) => Effect.Effect<SandboxImportConversationResult, SandboxAdminBridgeError>;
  }
>()("t3/sandbox/SandboxAdminBridge") {}

function validateEndpoint(
  operation: string,
  endpoint: SandboxAdminEndpoint,
): Effect.Effect<void, SandboxAdminBridgeError> {
  if (
    !Number.isInteger(endpoint.loopbackPort) ||
    endpoint.loopbackPort < 1 ||
    endpoint.loopbackPort > 65_535 ||
    endpoint.adminToken.trim().length === 0
  ) {
    return Effect.fail(
      new SandboxAdminBridgeError({
        sandboxId: endpoint.sandboxId,
        operation,
      }),
    );
  }
  return Effect.void;
}

function buildLoopbackWsUrl(loopbackPort: number): string {
  const url = new URL(`ws://127.0.0.1:${loopbackPort}/ws`);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  return url.toString();
}

export function isCollaboratorSession(session: AuthClientSession): boolean {
  if (session.current) return false;
  if (session.subject === DESKTOP_BOOTSTRAP_SUBJECT) return false;
  if (session.subject === SANDBOX_ADMIN_SUBJECT) return false;
  if (session.subject === CLOUD_CONNECT_SUBJECT) return false;
  if (session.sessionId.startsWith(REUSABLE_DEV_SESSION_PREFIX)) return false;
  if (session.sessionId.startsWith(SANDBOX_ADMIN_SESSION_PREFIX)) return false;
  if (session.modelPolicy !== undefined) return true;
  // Exclude unrestricted owner/T3 Connect admin sessions from collaborator listings.
  const granted = session.permissions ?? session.scopes;
  const hasAdminScope =
    granted.includes(AuthSettingsWriteScope) || granted.includes(AuthProvidersManageScope);
  if (hasAdminScope) return false;
  return session.subject === COLLABORATOR_SUBJECT || session.pairingLinkId !== undefined;
}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;

  const getJson = Effect.fnUntraced(function* (
    operation: string,
    endpoint: SandboxAdminEndpoint,
    routePath: string,
    timeout: Duration.Input = ADMIN_BRIDGE_TIMEOUT,
  ) {
    yield* validateEndpoint(operation, endpoint);
    const url = `http://127.0.0.1:${endpoint.loopbackPort}${routePath}`;
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${endpoint.adminToken}`),
    );
    return yield* Effect.scoped(
      httpClient.execute(request).pipe(
        Effect.flatMap((response) => {
          if (response.status < 200 || response.status >= 300) {
            return Effect.fail(
              new SandboxAdminBridgeError({
                sandboxId: endpoint.sandboxId,
                operation,
                statusCode: response.status,
              }),
            );
          }
          return response.json.pipe(
            Effect.mapError(
              (error) =>
                new SandboxAdminBridgeError({
                  sandboxId: endpoint.sandboxId,
                  operation,
                  statusCode: response.status,
                  detail: sanitizeBridgeErrorDetail(error),
                }),
            ),
          );
        }),
      ),
    ).pipe(
      Effect.timeout(timeout),
      Effect.mapError((error) =>
        isSandboxAdminBridgeError(error)
          ? error
          : new SandboxAdminBridgeError({
              sandboxId: endpoint.sandboxId,
              operation,
              detail: sanitizeBridgeErrorDetail(error),
            }),
      ),
    );
  });

  const postJson = Effect.fnUntraced(function* (
    operation: string,
    endpoint: SandboxAdminEndpoint,
    routePath: string,
    body?: unknown,
    timeout: Duration.Input = ADMIN_BRIDGE_TIMEOUT,
  ) {
    yield* validateEndpoint(operation, endpoint);
    const url = `http://127.0.0.1:${endpoint.loopbackPort}${routePath}`;
    const baseRequest = HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${endpoint.adminToken}`),
    );
    const request =
      body === undefined
        ? baseRequest
        : yield* HttpClientRequest.bodyJson(baseRequest, body).pipe(
            Effect.mapError(
              (error) =>
                new SandboxAdminBridgeError({
                  sandboxId: endpoint.sandboxId,
                  operation,
                  detail: sanitizeBridgeErrorDetail(error),
                }),
            ),
          );
    return yield* Effect.scoped(
      httpClient.execute(request).pipe(
        Effect.flatMap((response) => {
          if (response.status < 200 || response.status >= 300) {
            return Effect.fail(
              new SandboxAdminBridgeError({
                sandboxId: endpoint.sandboxId,
                operation,
                statusCode: response.status,
              }),
            );
          }
          return response.json.pipe(
            Effect.mapError(
              (error) =>
                new SandboxAdminBridgeError({
                  sandboxId: endpoint.sandboxId,
                  operation,
                  statusCode: response.status,
                  detail: sanitizeBridgeErrorDetail(error),
                }),
            ),
          );
        }),
      ),
    ).pipe(
      Effect.timeout(timeout),
      Effect.mapError((error) =>
        isSandboxAdminBridgeError(error)
          ? error
          : new SandboxAdminBridgeError({
              sandboxId: endpoint.sandboxId,
              operation,
              detail: sanitizeBridgeErrorDetail(error),
            }),
      ),
    );
  });

  const withRpcClient = <A, E>(
    operation: string,
    endpoint: SandboxAdminEndpoint,
    use: (
      client: RpcClient.RpcClient<RpcGroup.Rpcs<typeof WsRpcGroup>, RpcClientError.RpcClientError>,
    ) => Effect.Effect<A, E>,
  ): Effect.Effect<A, SandboxAdminBridgeError> =>
    validateEndpoint(operation, endpoint).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const protocolLayer = RpcClient.layerProtocolSocket().pipe(
            Layer.provide(
              Socket.layerWebSocket(buildLoopbackWsUrl(endpoint.loopbackPort), {
                headers: { authorization: `Bearer ${endpoint.adminToken}` },
              }).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
            ),
            Layer.provide(RpcSerialization.layerJson),
          );
          return yield* Effect.gen(function* () {
            const client = yield* RpcClient.make(WsRpcGroup);
            return yield* use(client);
          }).pipe(Effect.provide(protocolLayer));
        }).pipe(
          Effect.scoped,
          Effect.timeout(ADMIN_BRIDGE_TIMEOUT),
          Effect.mapError((error) =>
            isSandboxAdminBridgeError(error)
              ? error
              : new SandboxAdminBridgeError({
                  sandboxId: endpoint.sandboxId,
                  operation,
                  detail: sanitizeBridgeErrorDetail(error),
                }),
          ),
        ),
      ),
    );

  const waitForReady = Effect.fn("SandboxAdminBridge.waitForReady")(function* (
    endpoint: Pick<SandboxAdminEndpoint, "sandboxId" | "loopbackPort">,
    options?: WaitForSandboxReadyOptions,
  ) {
    if (
      !Number.isInteger(endpoint.loopbackPort) ||
      endpoint.loopbackPort < 1 ||
      endpoint.loopbackPort > 65_535
    ) {
      return yield* new SandboxAdminBridgeError({
        sandboxId: endpoint.sandboxId,
        operation: "waitForReady",
      });
    }
    const timeoutMs = Math.max(0, options?.timeoutMs ?? READINESS_DEFAULT_TIMEOUT_MS);
    const initialDelayMs = Math.max(
      1,
      options?.pollIntervalMs ?? READINESS_DEFAULT_POLL_INTERVAL_MS,
    );
    const deadlineMs = (yield* Clock.currentTimeMillis) + timeoutMs;
    const url = `http://127.0.0.1:${endpoint.loopbackPort}${READINESS_PATH}`;
    let delayMs = initialDelayMs;
    while (true) {
      const ready = yield* Effect.scoped(
        httpClient.execute(HttpClientRequest.get(url)).pipe(
          Effect.map((response) => response.status >= 200 && response.status < 300),
          Effect.timeout(READINESS_PROBE_TIMEOUT),
          Effect.orElseSucceed(() => false),
        ),
      );
      if (ready) return;
      const remainingMs = deadlineMs - (yield* Clock.currentTimeMillis);
      if (remainingMs <= 0) {
        return yield* new SandboxAdminBridgeError({
          sandboxId: endpoint.sandboxId,
          operation: "waitForReady",
          detail: "request timed out",
        });
      }
      yield* Effect.sleep(Duration.millis(Math.min(delayMs, remainingMs)));
      delayMs = Math.min(delayMs * 2, READINESS_MAX_POLL_INTERVAL_MS);
    }
  });

  const setDisplayName = Effect.fn("SandboxAdminBridge.setDisplayName")(function* (
    endpoint: SandboxAdminEndpoint,
    name: string,
  ) {
    yield* withRpcClient("setDisplayName", endpoint, (client) =>
      client[WS_METHODS.serverUpdateSettings]({
        patch: { environmentName: name },
      }),
    );
  });

  const refreshProviders = Effect.fn("SandboxAdminBridge.refreshProviders")(function* (
    endpoint: SandboxAdminEndpoint,
    options?: { readonly refreshModels?: boolean },
  ) {
    yield* withRpcClient("refreshProviders", endpoint, (client) =>
      client[WS_METHODS.serverRefreshProviders]({
        fresh: true,
        refreshModels: options?.refreshModels === true,
      }),
    );
  });

  const logoutAntigravity = Effect.fn("SandboxAdminBridge.logoutAntigravity")(function* (
    endpoint: SandboxAdminEndpoint,
    instanceId?: ProviderInstanceId,
  ) {
    yield* withRpcClient("logoutAntigravity", endpoint, (client) =>
      Effect.gen(function* () {
        const targetIds =
          instanceId !== undefined
            ? [instanceId]
            : yield* client[WS_METHODS.serverGetConfig]({}).pipe(
                Effect.map((config) => {
                  const configured = Object.entries(config.settings.providerInstances)
                    .filter(([, instance]) => instance.driver === ANTIGRAVITY_DRIVER_KIND)
                    .map(([id]) => ProviderInstanceId.make(id));
                  return configured.length > 0 ? configured : [DEFAULT_ANTIGRAVITY_INSTANCE_ID];
                }),
                Effect.orElseSucceed(() => [DEFAULT_ANTIGRAVITY_INSTANCE_ID]),
              );
        yield* Effect.forEach(
          targetIds,
          (id) => client[WS_METHODS.providerAuthLogout]({ instanceId: id }),
          { concurrency: 1, discard: true },
        );
      }),
    );
  });

  const createCollaboratorPairingCredential = Effect.fn(
    "SandboxAdminBridge.createCollaboratorPairingCredential",
  )(function* (endpoint: SandboxAdminEndpoint, input: CreateSandboxCollaboratorPairingInput) {
    const json = yield* postJson(
      "createCollaboratorPairingCredential",
      endpoint,
      "/api/auth/pairing-token",
      {
        ...(input.label !== undefined ? { label: input.label } : {}),
        scopes: [...input.scopes],
        modelPolicy: input.modelPolicy,
        ...(input.maxSessionExpiresAt
          ? { maxSessionExpiresAt: DateTime.formatIso(input.maxSessionExpiresAt) }
          : {}),
        ...(input.ttlMinutes !== undefined ? { ttlMinutes: input.ttlMinutes } : {}),
        ...(input.reusable !== undefined ? { reusable: input.reusable } : {}),
      },
    );
    return yield* decodePairingCredentialResult(json).pipe(
      Effect.mapError(
        (error) =>
          new SandboxAdminBridgeError({
            sandboxId: endpoint.sandboxId,
            operation: "createCollaboratorPairingCredential",
            detail: sanitizeBridgeErrorDetail(error),
          }),
      ),
    );
  });

  const listCollaboratorSessions = Effect.fn("SandboxAdminBridge.listCollaboratorSessions")(
    function* (endpoint: SandboxAdminEndpoint) {
      return yield* withRpcClient("listCollaboratorSessions", endpoint, (client) =>
        client[WS_METHODS.subscribeAuthAccess]({}).pipe(
          Stream.filter((event) => event.type === "snapshot"),
          Stream.runHead,
          Effect.map((head) =>
            Option.isSome(head) && head.value.type === "snapshot"
              ? head.value.payload.clientSessions.filter(isCollaboratorSession)
              : [],
          ),
        ),
      );
    },
  );

  const listActivePairingLinkIds = Effect.fn("SandboxAdminBridge.listActivePairingLinkIds")(
    function* (endpoint: SandboxAdminEndpoint) {
      return yield* withRpcClient("listActivePairingLinkIds", endpoint, (client) =>
        client[WS_METHODS.subscribeAuthAccess]({}).pipe(
          Stream.filter((event) => event.type === "snapshot"),
          Stream.runHead,
          Effect.map((head) =>
            Option.isSome(head) && head.value.type === "snapshot"
              ? head.value.payload.pairingLinks.map((link) => link.id)
              : [],
          ),
        ),
      );
    },
  );

  const revokePairingLink = Effect.fn("SandboxAdminBridge.revokePairingLink")(function* (
    endpoint: SandboxAdminEndpoint,
    pairingLinkId: string,
  ) {
    const json = yield* postJson("revokePairingLink", endpoint, "/api/auth/pairing-links/revoke", {
      id: pairingLinkId,
    });
    const decoded = yield* decodeRevokeClientResponse(json).pipe(
      Effect.mapError(
        (error) =>
          new SandboxAdminBridgeError({
            sandboxId: endpoint.sandboxId,
            operation: "revokePairingLink",
            detail: sanitizeBridgeErrorDetail(error),
          }),
      ),
    );
    return decoded.revoked;
  });

  const updateCollaboratorModelPolicy = Effect.fn(
    "SandboxAdminBridge.updateCollaboratorModelPolicy",
  )(function* (
    endpoint: SandboxAdminEndpoint,
    input: {
      readonly sessionId: AuthSessionId;
      readonly modelPolicy: AuthModelPolicy | null;
    },
  ) {
    return yield* withRpcClient("updateCollaboratorModelPolicy", endpoint, (client) =>
      client[WS_METHODS.authSessionUpdateModelPolicy](input),
    );
  });

  const revokeCollaboratorSession = Effect.fn("SandboxAdminBridge.revokeCollaboratorSession")(
    function* (endpoint: SandboxAdminEndpoint, sessionId: AuthSessionId) {
      const json = yield* postJson(
        "revokeCollaboratorSession",
        endpoint,
        "/api/auth/clients/revoke",
        {
          sessionId,
        },
      );
      const decoded = yield* decodeRevokeClientResponse(json).pipe(
        Effect.mapError(
          (error) =>
            new SandboxAdminBridgeError({
              sandboxId: endpoint.sandboxId,
              operation: "revokeCollaboratorSession",
              detail: sanitizeBridgeErrorDetail(error),
            }),
        ),
      );
      return decoded.revoked;
    },
  );

  const getUsageSummary = Effect.fn("SandboxAdminBridge.getUsageSummary")(function* (
    endpoint: SandboxAdminEndpoint,
    input: UsageSummaryInput,
  ) {
    return yield* withRpcClient("getUsageSummary", endpoint, (client) =>
      client[WS_METHODS.serverGetUsageSummary](input),
    );
  });

  const getEnvironmentId = Effect.fn("SandboxAdminBridge.getEnvironmentId")(function* (
    endpoint: Pick<SandboxAdminEndpoint, "sandboxId" | "loopbackPort">,
  ) {
    const url = `http://127.0.0.1:${endpoint.loopbackPort}${READINESS_PATH}`;
    return yield* Effect.scoped(
      httpClient.execute(HttpClientRequest.get(url)).pipe(
        Effect.flatMap((response) =>
          response.status >= 200 && response.status < 300 ? response.json : Effect.succeed(null),
        ),
        Effect.map((json) => {
          if (typeof json !== "object" || json === null) return null;
          const value = (json as Record<string, unknown>).environmentId;
          return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
        }),
      ),
    ).pipe(
      Effect.timeout(READINESS_PROBE_TIMEOUT),
      Effect.orElseSucceed(() => null),
    );
  });

  const getCloudLinkState = Effect.fn("SandboxAdminBridge.getCloudLinkState")(function* (
    endpoint: SandboxAdminEndpoint,
  ) {
    return yield* getJson("getCloudLinkState", endpoint, "/api/connect/link-state");
  });

  const createCloudLinkProof = Effect.fn("SandboxAdminBridge.createCloudLinkProof")(function* (
    endpoint: SandboxAdminEndpoint,
    payload: RelayLinkProofRequest,
  ) {
    const json = yield* postJson(
      "createCloudLinkProof",
      endpoint,
      "/api/connect/link-proof",
      payload,
      CLOUD_LINK_BRIDGE_TIMEOUT,
    );
    if (typeof json !== "string" || json.trim().length === 0) {
      return yield* new SandboxAdminBridgeError({
        sandboxId: endpoint.sandboxId,
        operation: "createCloudLinkProof",
        detail: "invalid response payload",
      });
    }
    return json;
  });

  const applyCloudRelayConfig = Effect.fn("SandboxAdminBridge.applyCloudRelayConfig")(function* (
    endpoint: SandboxAdminEndpoint,
    payload: RelayEnvironmentConfigRequest,
  ) {
    return yield* postJson(
      "applyCloudRelayConfig",
      endpoint,
      "/api/connect/relay-config",
      payload,
      CLOUD_LINK_BRIDGE_TIMEOUT,
    );
  });

  const unlinkCloud = Effect.fn("SandboxAdminBridge.unlinkCloud")(function* (
    endpoint: SandboxAdminEndpoint,
  ) {
    yield* postJson("unlinkCloud", endpoint, "/api/connect/unlink", {}, CLOUD_LINK_BRIDGE_TIMEOUT);
  });

  const importConversation = Effect.fn("SandboxAdminBridge.importConversation")(function* (
    endpoint: SandboxAdminEndpoint,
    input: SandboxImportConversationInput,
  ) {
    return yield* withRpcClient("importConversation", endpoint, (client) =>
      client[WS_METHODS.sandboxImportConversation](input),
    );
  });

  return SandboxAdminBridge.of({
    waitForReady,
    setDisplayName,
    refreshProviders,
    logoutAntigravity,
    createCollaboratorPairingCredential,
    listCollaboratorSessions,
    listActivePairingLinkIds,
    revokePairingLink,
    updateCollaboratorModelPolicy,
    revokeCollaboratorSession,
    getUsageSummary,
    getEnvironmentId,
    getCloudLinkState,
    createCloudLinkProof,
    applyCloudRelayConfig,
    unlinkCloud,
    importConversation,
  });
});

export const layer = Layer.effect(SandboxAdminBridge, make);
