import {
  AuthAccessWriteScope,
  OPENBOT_BROWSER_EXTENSION_X_RULES_PATH,
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotClientBrowserFailureCode,
  OpenBotClientBrowserResultData,
  OpenBotClientBrowserTab,
  TrimmedNonEmptyString,
  X_PAGE_RULES_DEFAULT,
  xPageRulesHash,
} from "@t3tools/contracts";
import {
  WEBHOOK_DELIVERY_BODY_BYTES_LIMIT as maxBytes,
  WebhookProtocol as protocol,
  type WebhookIngressDelivery,
} from "@t3tools/openbot-vendor";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
import {
  HttpIncomingMessage,
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { collectComputerActivityReport } from "./BotExtensions.ts";
import {
  OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH,
  OPENBOT_CLIENT_BROWSER_POLL_PATH,
  OPENBOT_CLIENT_BROWSER_REGISTER_PATH,
  OPENBOT_CLIENT_BROWSER_RESULT_PATH,
  OPENBOT_CLIENT_BROWSER_TOKEN_PATH,
} from "./BotClientBrowser.ts";
import { OPENBOT_DASHBOARD_PAGE_PATH_PREFIX } from "./BotDashboardPages.ts";
import { OPENBOT_GITHUB_WEBHOOK_PATH } from "./BotGitHub.ts";
import { OPENBOT_GOOGLE_APPS_OAUTH_CALLBACK_PATH } from "./BotGoogleApps.ts";
import {
  OPENBOT_MOBILE_BRIDGE_INSTALL_PATH,
  OPENBOT_MOBILE_BRIDGE_REDEEM_PATH,
} from "./BotMobileDeviceBridge.ts";
import { OPENBOT_OUTLOOK_OAUTH_CALLBACK_PATH } from "./BotOutlook.ts";
import { OPENBOT_MCP_LINK_ROUTE } from "./BotMcpAccess.ts";
import { OpenBotBots } from "./OpenBotBots.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";

const FORM_MEDIA_TYPE = "application/x-www-form-urlencoded";
const BEARER_PATTERN = /^Bearer\s+(\S+)$/iu;
const MCP_LINK_MAX_BYTES = 512 * 1024;
const PUBLISHED_PAGE_FORM_MAX_BYTES = 16_384;
const PUBLISHED_PAGE_POST_WINDOW_MS = 60_000;
const PUBLISHED_PAGE_POST_MAX_ATTEMPTS = 10;
const MOBILE_INSTALL_REDEEM_MAX_BYTES = 8 * 1024;
const CLIENT_BROWSER_CONTROL_MAX_BYTES = 256 * 1024;
const CLIENT_BROWSER_RESULT_MAX_BYTES = 2 * 1024 * 1024;

const ClientBrowserRegisterBodySchema = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  sharing: Schema.Boolean,
  tabs: Schema.Array(OpenBotClientBrowserTab),
});
const decodeClientBrowserRegisterBody = Schema.decodeUnknownOption(ClientBrowserRegisterBodySchema);

const ClientBrowserPollBodySchema = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  waitMs: Schema.optionalKey(Schema.Int),
  excludeRequestIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
const decodeClientBrowserPollBody = Schema.decodeUnknownOption(ClientBrowserPollBodySchema);

const ClientBrowserResultBodySchema = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  sessionId: TrimmedNonEmptyString,
  ok: Schema.Boolean,
  result: Schema.optionalKey(OpenBotClientBrowserResultData),
  error: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(OpenBotClientBrowserFailureCode),
});
const decodeClientBrowserResultBody = Schema.decodeUnknownOption(ClientBrowserResultBodySchema);

const ClientBrowserDisconnectBodySchema = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
});
const decodeClientBrowserDisconnectBody = Schema.decodeUnknownOption(
  ClientBrowserDisconnectBodySchema,
);

const ClientBrowserTokenBodySchema = Schema.Struct({
  label: Schema.optionalKey(TrimmedNonEmptyString),
});
const decodeClientBrowserTokenBody = Schema.decodeUnknownOption(ClientBrowserTokenBodySchema);

export const OPENBOT_COMPUTER_ACTIVITY_PATH = "/api/openbot/computer-activity";
const COMPUTER_ACTIVITY_POST_MAX_BYTES = 16 * 1024;

const ComputerActivityPostBodySchema = Schema.Struct({
  idleSeconds: Schema.Number,
  memberId: Schema.optionalKey(TrimmedNonEmptyString),
  sessionId: Schema.optionalKey(TrimmedNonEmptyString),
});
const decodeComputerActivityPostBody = Schema.decodeUnknownOption(ComputerActivityPostBodySchema);

const sets = [
  {
    timestamp: protocol.WEBHOOK_TIMESTAMP_HEADER,
    deliveryId: protocol.WEBHOOK_DELIVERY_ID_HEADER,
    signature: protocol.WEBHOOK_SIGNATURE_HEADER,
    pattern: protocol.WEBHOOK_SIGNATURE_PATTERN,
  },
  ...protocol.STANDARD_WEBHOOK_HEADER_SETS.map(
    (names) =>
      ({
        ...names,
        pattern: protocol.STANDARD_WEBHOOK_SIGNATURE_PATTERN,
        format: protocol.STANDARD_WEBHOOKS_FORMAT,
      }) as const,
  ),
];

function bearerToken(authorization: string | undefined): string | null {
  const match = authorization === undefined ? null : BEARER_PATTERN.exec(authorization);
  return match?.[1] ?? null;
}

function signedHeaders(
  headers: Readonly<Record<string, string>>,
  pathToken: string | null,
  nowSeconds: number,
  deliveryId: string,
): Omit<WebhookIngressDelivery, "body" | "routeId"> | null {
  for (const set of sets) {
    const timestamp = headers[set.timestamp];
    const headerDeliveryId = headers[set.deliveryId];
    const signature = headers[set.signature];
    if (timestamp == null && headerDeliveryId == null && signature == null) continue;
    if (
      !timestamp ||
      !headerDeliveryId ||
      !signature ||
      !protocol.WEBHOOK_TIMESTAMP_PATTERN.test(timestamp) ||
      !protocol.WEBHOOK_DELIVERY_ID_PATTERN.test(headerDeliveryId) ||
      !set.pattern.test(signature)
    )
      return null;
    return {
      timestamp,
      deliveryId: headerDeliveryId,
      signature,
      ...("format" in set ? { format: set.format } : {}),
    };
  }
  const token = pathToken ?? bearerToken(headers["authorization"]);
  if (token !== null) {
    if (!protocol.WEBHOOK_URL_TOKEN_PATTERN.test(token)) return null;
    return {
      timestamp: String(nowSeconds),
      deliveryId,
      signature: token,
      format: protocol.URL_TOKEN_WEBHOOK_FORMAT,
    };
  }
  return null;
}

const answer = (status: number) =>
  HttpServerResponse.empty({ status, headers: { "cache-control": "no-store" } });

export const layerBotWebhookRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const {
      webhooks,
      github,
      messaging,
      workflows,
      extensions,
      computerUse,
      clientComputer,
      adminPolicies,
      bots,
      mcpAccess,
      dashboardPages,
      googleApps,
      outlook,
      mobileBridge,
      clientBrowser,
      safeMode,
    } = yield* OpenBotChannels;
    const random = yield* SecureRandom.SecureRandom;
    const maybeBots = yield* Effect.serviceOption(OpenBotBots);
    const maybeAuth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
    const maybeConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const maybePath = yield* Effect.serviceOption(Path.Path);
    const windows = new Map<string, { since: number; count: number }>();
    const publishedPagePostWindows = new Map<string, { since: number; count: number }>();

    const servePublishedPage = Effect.fn("OpenBotWebhookRoute.servePublishedPage")(
      function* (request: HttpServerRequest.HttpServerRequest) {
        const { slug } = yield* HttpRouter.params;
        if (!slug) return answer(404);
        const method = request.method.toUpperCase();
        let bodyText: string | undefined;
        if (method === "POST") {
          const now = yield* Clock.currentTimeMillis;
          const clientIp =
            Option.getOrNull(request.remoteAddress) ??
            request.headers["x-forwarded-for"]?.split(",")[0]?.trim() ??
            "unknown";
          const rateKey = `${slug.trim().toLowerCase()}:${clientIp}`;
          const current = publishedPagePostWindows.get(rateKey);
          if (current && now - current.since < PUBLISHED_PAGE_POST_WINDOW_MS) {
            if (++current.count > PUBLISHED_PAGE_POST_MAX_ATTEMPTS) {
              return HttpServerResponse.empty({
                status: 429,
                headers: {
                  "cache-control": "no-store",
                  "retry-after": String(Math.ceil(PUBLISHED_PAGE_POST_WINDOW_MS / 1_000)),
                },
              });
            }
          } else {
            publishedPagePostWindows.delete(rateKey);
            if (publishedPagePostWindows.size >= 10_000) {
              const oldest = publishedPagePostWindows.keys().next();
              if (!oldest.done) publishedPagePostWindows.delete(oldest.value);
            }
            publishedPagePostWindows.set(rateKey, { since: now, count: 1 });
          }
          const length = Number(request.headers["content-length"] ?? "0");
          if (!Number.isFinite(length) || length > PUBLISHED_PAGE_FORM_MAX_BYTES) {
            return answer(413);
          }
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(
              HttpIncomingMessage.MaxBodySize,
              ByteSize.bytes(PUBLISHED_PAGE_FORM_MAX_BYTES),
            ),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > PUBLISHED_PAGE_FORM_MAX_BYTES) {
            return answer(413);
          }
          bodyText = Buffer.from(body.value).toString("utf8");
        }
        const forwardedProto = request.headers["x-forwarded-proto"]
          ?.split(",")[0]
          ?.trim()
          .toLowerCase();
        const secure =
          forwardedProto === "https" || request.url.toLowerCase().startsWith("https://");
        const response = yield* dashboardPages.handlePublishedPageRequest(slug, {
          method,
          cookieHeader: request.headers["cookie"],
          contentType: request.headers["content-type"],
          body: bodyText,
          secure,
        });
        if (response.body.length === 0) {
          return HttpServerResponse.empty({
            status: response.status,
            headers: response.headers,
          });
        }
        return HttpServerResponse.text(response.body, {
          status: response.status,
          contentType: response.headers["content-type"] ?? "text/html; charset=utf-8",
          headers: response.headers,
        });
      },
      Effect.catchCause(() => Effect.succeed(answer(500))),
    );

    yield* router.add("GET", `${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/:slug`, servePublishedPage);
    yield* router.add("POST", `${OPENBOT_DASHBOARD_PAGE_PATH_PREFIX}/:slug`, servePublishedPage);

    yield* router.add("POST", OPENBOT_MCP_LINK_ROUTE, (request) =>
      Effect.gen(function* () {
        if (Option.isNone(maybeAuth)) return answer(503);
        const session = yield* maybeAuth.value.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return answer(401);
        if (!session.value.scopes.includes(AuthAccessWriteScope)) return answer(403);
        const length = Number(request.headers["content-length"] ?? "0");
        if (!Number.isFinite(length) || length > MCP_LINK_MAX_BYTES) return answer(413);
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(MCP_LINK_MAX_BYTES),
          ),
          Effect.option,
        );
        if (Option.isNone(body) || body.value.byteLength > MCP_LINK_MAX_BYTES) return answer(413);
        const outcome = yield* mcpAccess.receiveLinkRequest(
          request.headers,
          new Uint8Array(body.value),
          { authenticated: true },
        );
        if (outcome.body === null) {
          return answer(outcome.status);
        }
        return HttpServerResponse.jsonUnsafe(outcome.body, {
          status: outcome.status,
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
    );

    const proxyOpenBotMcp = Effect.fn("OpenBotWebhookRoute.proxyOpenBotMcp")(
      function* (request: HttpServerRequest.HttpServerRequest, targetPathname: string) {
        const parsed = new URL(request.url, "http://localhost");
        const targetPath = `${targetPathname}${parsed.search}`;
        const hasBody = request.method !== "GET" && request.method !== "HEAD";
        let body: Uint8Array | null = null;
        if (hasBody) {
          const length = Number(request.headers["content-length"] ?? "0");
          if (!Number.isFinite(length) || length > MCP_LINK_MAX_BYTES) return answer(413);
          const rawBody = yield* request.arrayBuffer.pipe(
            Effect.provideService(
              HttpIncomingMessage.MaxBodySize,
              ByteSize.bytes(MCP_LINK_MAX_BYTES),
            ),
            Effect.option,
          );
          if (Option.isNone(rawBody) || rawBody.value.byteLength > MCP_LINK_MAX_BYTES) {
            return answer(413);
          }
          body = new Uint8Array(rawBody.value);
        }
        const proxied = yield* mcpAccess.proxyHttpRequestStream({
          method: request.method,
          targetPath,
          headers: request.headers,
          body,
        });
        const contentType = proxied.headers["content-type"] ?? "application/octet-stream";
        if (proxied.kind === "stream") {
          return HttpServerResponse.stream(proxied.stream, {
            status: proxied.status,
            contentType,
            headers: proxied.headers,
          });
        }
        return HttpServerResponse.uint8Array(proxied.body, {
          status: proxied.status,
          contentType,
          headers: proxied.headers,
        });
      },
      Effect.catchCause(() => Effect.succeed(answer(502))),
    );

    for (const method of ["GET", "POST", "DELETE", "OPTIONS"] as const) {
      yield* router.add(method, "/mcp/invite", (request) =>
        proxyOpenBotMcp(request, "/mcp/invite"),
      );
      yield* router.add(method, "/openbot-mcp/mcp", (request) => proxyOpenBotMcp(request, "/mcp"));
      yield* router.add(method, "/openbot-mcp/invite", (request) =>
        proxyOpenBotMcp(request, "/mcp/invite"),
      );
      yield* router.add(method, "/openbot-mcp/oauth/:step", (request) =>
        Effect.gen(function* () {
          const { step } = yield* HttpRouter.params;
          return yield* proxyOpenBotMcp(request, `/oauth/${step ?? ""}`);
        }),
      );
      yield* router.add(
        method,
        "/.well-known/oauth-protected-resource/openbot-mcp/mcp",
        (request) => proxyOpenBotMcp(request, "/.well-known/oauth-protected-resource/mcp"),
      );
      yield* router.add(method, "/.well-known/oauth-authorization-server/openbot-mcp", (request) =>
        proxyOpenBotMcp(request, "/.well-known/oauth-authorization-server"),
      );
      yield* router.add(method, "/openbot-mcp/.well-known/oauth-authorization-server", (request) =>
        proxyOpenBotMcp(request, "/.well-known/oauth-authorization-server"),
      );
    }

    const serveSiteFile = Effect.fn("OpenBotWebhookRoute.serveSiteFile")(
      function* (request: HttpServerRequest.HttpServerRequest, slug: string, filePath: string) {
        const requiresAuth = extensions.siteRequiresAuth(slug);
        let accessOptions: {
          readonly authenticated: boolean;
          readonly orgMember?: boolean;
          readonly memberEmail?: string;
          readonly memberId?: string;
        } = { authenticated: false };
        if (requiresAuth) {
          if (Option.isNone(maybeAuth)) return answer(401);
          const session = yield* maybeAuth.value
            .authenticateHttpRequest(request)
            .pipe(Effect.option);
          if (Option.isNone(session)) return answer(401);
          const isAdminSession = session.value.scopes.includes(AuthAccessWriteScope);
          const subjectTrimmed = session.value.subject.trim();
          const memberEmail = subjectTrimmed.includes("@") ? subjectTrimmed : undefined;
          const memberId = !memberEmail && subjectTrimmed.length > 0 ? subjectTrimmed : undefined;
          accessOptions = {
            authenticated: true,
            ...(isAdminSession ? { orgMember: true } : {}),
            ...(memberEmail !== undefined ? { memberEmail } : {}),
            ...(memberId !== undefined ? { memberId } : {}),
          };
        }
        const file = yield* extensions.readSiteFile(slug, filePath, accessOptions).pipe(
          Effect.map((result) => ({ _tag: "ok" as const, result })),
          Effect.catch((error) => Effect.succeed({ _tag: "err" as const, error })),
        );
        if (file._tag === "err") {
          return answer(
            file.error.reason === "not-found" ? 404 : file.error.reason === "refused" ? 403 : 500,
          );
        }
        return HttpServerResponse.uint8Array(file.result.bytes, {
          status: file.result.httpStatus ?? 200,
          contentType: file.result.contentType,
          headers: {
            "cache-control": requiresAuth ? "private, no-store" : "public, max-age=60",
            "x-content-type-options": "nosniff",
            "content-security-policy":
              "default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https:; sandbox allow-scripts allow-forms allow-popups",
          },
        });
      },
      Effect.catchCause(() => Effect.succeed(answer(500))),
    );

    yield* router.add("GET", "/api/openbot/near-signature", (request) =>
      Effect.gen(function* () {
        const outcome = yield* extensions.handleNearSignatureCallback(request.url).pipe(
          Effect.orElseSucceed(() => ({
            ok: false as const,
            message: "Could not process NEAR signature callback.",
          })),
        );
        return HttpServerResponse.text(
          outcome.ok ? "Signature received. You may close this tab." : outcome.message,
          {
            status: outcome.ok ? 200 : 400,
            headers: { "cache-control": "no-store" },
          },
        );
      }),
    );

    yield* router.add("GET", OPENBOT_COMPUTER_ACTIVITY_PATH, (request) =>
      Effect.gen(function* () {
        if (Option.isNone(maybeAuth) || !computerUse || !clientComputer) return answer(503);
        const session = yield* maybeAuth.value.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return answer(401);
        if (!session.value.scopes.includes(AuthAccessWriteScope)) return answer(403);
        const url = new URL(request.url, "http://localhost");
        const agentIdParam = url.searchParams.get("agentId")?.trim();
        const limitRaw = url.searchParams.get("limit");
        const parsedLimit = limitRaw !== null ? Number.parseInt(limitRaw, 10) : undefined;
        const limit =
          parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
            ? Math.min(200, parsedLimit)
            : undefined;
        const capturesDir =
          Option.isSome(maybeConfig) && Option.isSome(maybePath)
            ? maybePath.value.join(maybeConfig.value.stateDir, "openbot-captures")
            : null;
        const report = yield* collectComputerActivityReport({
          computerUseSnapshot: computerUse.snapshot(),
          clientComputerSnapshot: clientComputer.snapshot(),
          auditEntries: adminPolicies ? adminPolicies.listAudit({ limit: 200 }).entries : [],
          bots: bots ? bots.all().map((bot) => ({ id: bot.id, name: bot.name })) : [],
          capturesDir,
          filter: {
            ...(agentIdParam ? { agentId: agentIdParam } : {}),
            ...(limit !== undefined ? { limit } : {}),
          },
        });
        return HttpServerResponse.jsonUnsafe(report, {
          status: 200,
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_COMPUTER_ACTIVITY_PATH, (request) =>
      Effect.gen(function* () {
        if (Option.isNone(maybeAuth) || !computerUse) return answer(503);
        const session = yield* maybeAuth.value.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return answer(401);
        if (!session.value.scopes.includes(AuthAccessWriteScope)) return answer(403);
        const raw = yield* readJsonBody(request, COMPUTER_ACTIVITY_POST_MAX_BYTES);
        if (!raw.ok) return answer(raw.status);
        const decoded = decodeComputerActivityPostBody(raw.value);
        if (
          Option.isNone(decoded) ||
          !Number.isFinite(decoded.value.idleSeconds) ||
          decoded.value.idleSeconds < 0
        ) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Invalid computer activity payload. Expected non-negative idleSeconds." },
            { status: 400, headers: { "cache-control": "no-store" } },
          );
        }
        const recorded = yield* computerUse.recordClientActivity({
          memberId: decoded.value.memberId ?? session.value.subject,
          sessionId: decoded.value.sessionId ?? session.value.sessionId,
          idleSeconds: decoded.value.idleSeconds,
        });
        return HttpServerResponse.jsonUnsafe(recorded, {
          status: 200,
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("GET", "/api/openbot/sites/:slug", (request) =>
      Effect.gen(function* () {
        const { slug } = yield* HttpRouter.params;
        if (!slug) return answer(404);
        return yield* serveSiteFile(request, slug, "index.html");
      }),
    );

    yield* router.add("GET", "/api/openbot/sites/:slug/*", (request) =>
      Effect.gen(function* () {
        const { slug } = yield* HttpRouter.params;
        if (!slug) return answer(404);
        const url = new URL(request.url, "http://localhost");
        const prefix = `/api/openbot/sites/${encodeURIComponent(slug)}/`;
        const rawPrefix = `/api/openbot/sites/${slug}/`;
        const relative = url.pathname.startsWith(prefix)
          ? url.pathname.slice(prefix.length)
          : url.pathname.startsWith(rawPrefix)
            ? url.pathname.slice(rawPrefix.length)
            : "index.html";
        return yield* serveSiteFile(request, slug, relative || "index.html");
      }),
    );

    yield* router.add("POST", "/api/openbot/transfer/import", (request) =>
      Effect.gen(function* () {
        if (Option.isNone(maybeBots) || Option.isNone(maybeAuth)) return answer(503);
        if (safeMode.isActive()) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Server is in safe mode; transfer imports are disabled." },
            { status: 503, headers: { "cache-control": "no-store" } },
          );
        }
        const session = yield* maybeAuth.value.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return answer(401);
        if (!session.value.scopes.includes(AuthAccessWriteScope)) return answer(403);
        const transferMaxBytes = 200 * 1024 * 1024;
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(transferMaxBytes)),
          Effect.option,
        );
        if (Option.isNone(body) || body.value.byteLength === 0) return answer(400);
        const url = new URL(request.url, "http://localhost");
        const flag = (name: string, fallback: boolean) => {
          const raw = url.searchParams.get(name);
          if (raw === "true" || raw === "1") return true;
          if (raw === "false" || raw === "0") return false;
          return fallback;
        };
        const applied = yield* maybeBots.value.transfer.importZipBuffer(
          new Uint8Array(body.value),
          {
            includeWorkflows: flag("includeWorkflows", true),
            includeSettings: flag("includeSettings", true),
            includeChannelMessages: flag("includeChannelMessages", true),
            includeHistory: flag("includeHistory", false),
            includeServerPreferences: flag("includeServerPreferences", false),
            timezone: url.searchParams.get("timezone")?.trim() || undefined,
          },
        );
        return HttpServerResponse.jsonUnsafe(applied, {
          status: 200,
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    const authenticateClientBrowser = Effect.fn("OpenBotWebhookRoute.authenticateClientBrowser")(
      function* (request: HttpServerRequest.HttpServerRequest): Effect.fn.Return<
        | {
            readonly ok: true;
            readonly memberId: string;
            readonly via: "extension-token" | "session";
          }
        | { readonly ok: false; readonly status: 401 | 403 }
      > {
        const bearer = bearerToken(request.headers["authorization"]);
        if (bearer !== null) {
          const verified = yield* clientBrowser.verifyConnectionToken(bearer);
          if (verified !== null) {
            return {
              ok: true as const,
              memberId: verified.memberId,
              via: "extension-token" as const,
            };
          }
        }
        if (Option.isSome(maybeAuth)) {
          const session = yield* maybeAuth.value
            .authenticateHttpRequest(request)
            .pipe(Effect.option);
          if (Option.isSome(session)) {
            if (!session.value.scopes.includes(AuthAccessWriteScope)) {
              return { ok: false as const, status: 403 as const };
            }
            return {
              ok: true as const,
              memberId: OPENBOT_LOCAL_MEMBER_ID,
              via: "session" as const,
            };
          }
        }
        return { ok: false as const, status: 401 as const };
      },
    );

    const readJsonBody = Effect.fn("OpenBotWebhookRoute.readJsonBody")(function* (
      request: HttpServerRequest.HttpServerRequest,
      limitBytes: number,
    ): Effect.fn.Return<
      | { readonly ok: true; readonly value: unknown }
      | { readonly ok: false; readonly status: 400 | 413 }
    > {
      const length = Number(request.headers["content-length"] ?? "0");
      if (!Number.isFinite(length) || length > limitBytes) {
        return { ok: false as const, status: 413 as const };
      }
      const raw = yield* request.arrayBuffer.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(limitBytes)),
        Effect.option,
      );
      if (Option.isNone(raw) || raw.value.byteLength > limitBytes) {
        return { ok: false as const, status: 413 as const };
      }
      const rawText = Buffer.from(raw.value).toString("utf8").trim();
      if (rawText.length === 0) {
        return { ok: false as const, status: 400 as const };
      }
      const parsed = yield* Effect.try({
        try: () => parseJsonUnknown(rawText),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed === null) {
        return { ok: false as const, status: 400 as const };
      }
      return { ok: true as const, value: parsed };
    });

    yield* router.add("POST", OPENBOT_CLIENT_BROWSER_TOKEN_PATH, (request) =>
      Effect.gen(function* () {
        if (Option.isNone(maybeAuth)) return answer(503);
        const session = yield* maybeAuth.value.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return answer(401);
        if (!session.value.scopes.includes(AuthAccessWriteScope)) return answer(403);
        const length = Number(request.headers["content-length"] ?? "0");
        if (!Number.isFinite(length) || length > CLIENT_BROWSER_CONTROL_MAX_BYTES) {
          return answer(413);
        }
        const raw = yield* request.arrayBuffer.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(CLIENT_BROWSER_CONTROL_MAX_BYTES),
          ),
          Effect.option,
        );
        if (Option.isNone(raw) || raw.value.byteLength > CLIENT_BROWSER_CONTROL_MAX_BYTES) {
          return answer(413);
        }
        const rawText = Buffer.from(raw.value).toString("utf8").trim();
        let label: string | undefined;
        if (rawText.length > 0) {
          const parsed = yield* Effect.try({
            try: () => parseJsonUnknown(rawText),
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          const decoded = parsed !== null ? decodeClientBrowserTokenBody(parsed) : Option.none();
          if (Option.isNone(decoded)) {
            return HttpServerResponse.jsonUnsafe(
              { error: "Invalid token request payload." },
              { status: 400, headers: { "cache-control": "no-store" } },
            );
          }
          label = decoded.value.label;
        }
        const issued = yield* clientBrowser.issueConnectionToken({
          ...(label !== undefined ? { label } : {}),
          memberId: OPENBOT_LOCAL_MEMBER_ID,
        });
        return HttpServerResponse.jsonUnsafe(issued, {
          status: 200,
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_CLIENT_BROWSER_REGISTER_PATH, (request) =>
      Effect.gen(function* () {
        const auth = yield* authenticateClientBrowser(request);
        if (!auth.ok) return answer(auth.status);
        const raw = yield* readJsonBody(request, CLIENT_BROWSER_CONTROL_MAX_BYTES);
        if (!raw.ok) return answer(raw.status);
        const decoded = decodeClientBrowserRegisterBody(raw.value);
        if (Option.isNone(decoded)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Invalid register payload. Expected sessionId, sharing, and tabs." },
            { status: 400, headers: { "cache-control": "no-store" } },
          );
        }
        const outcome = yield* clientBrowser.action({
          _tag: "setPresence",
          sessionId: decoded.value.sessionId,
          sharing: decoded.value.sharing,
          tabs: decoded.value.tabs,
          memberId: auth.memberId,
        });
        const session =
          outcome.snapshot.sessions.find((entry) => entry.sessionId === decoded.value.sessionId) ??
          null;
        return HttpServerResponse.jsonUnsafe(
          { ok: true, session, snapshot: outcome.snapshot },
          { status: 200, headers: { "cache-control": "no-store" } },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_CLIENT_BROWSER_POLL_PATH, (request) =>
      Effect.gen(function* () {
        const auth = yield* authenticateClientBrowser(request);
        if (!auth.ok) return answer(auth.status);
        const raw = yield* readJsonBody(request, CLIENT_BROWSER_CONTROL_MAX_BYTES);
        if (!raw.ok) return answer(raw.status);
        const decoded = decodeClientBrowserPollBody(raw.value);
        if (
          Option.isNone(decoded) ||
          (decoded.value.waitMs !== undefined &&
            (decoded.value.waitMs < 0 || decoded.value.waitMs > 25_000))
        ) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Invalid poll payload. Expected sessionId and optional waitMs (0..25000)." },
            { status: 400, headers: { "cache-control": "no-store" } },
          );
        }
        const polled = yield* clientBrowser.waitForPendingCommands({
          sessionId: decoded.value.sessionId,
          memberId: auth.memberId,
          ...(decoded.value.waitMs !== undefined ? { waitMs: decoded.value.waitMs } : {}),
          ...(decoded.value.excludeRequestIds !== undefined
            ? { excludeRequestIds: decoded.value.excludeRequestIds }
            : {}),
        });
        return HttpServerResponse.jsonUnsafe(
          { commands: polled.commands, snapshot: polled.snapshot },
          { status: 200, headers: { "cache-control": "no-store" } },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_CLIENT_BROWSER_RESULT_PATH, (request) =>
      Effect.gen(function* () {
        const auth = yield* authenticateClientBrowser(request);
        if (!auth.ok) return answer(auth.status);
        const raw = yield* readJsonBody(request, CLIENT_BROWSER_RESULT_MAX_BYTES);
        if (!raw.ok) return answer(raw.status);
        const decoded = decodeClientBrowserResultBody(raw.value);
        if (Option.isNone(decoded)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Invalid command result payload." },
            { status: 400, headers: { "cache-control": "no-store" } },
          );
        }
        const submitted = yield* clientBrowser.action({
          _tag: "submitCommandResult",
          requestId: decoded.value.requestId,
          sessionId: decoded.value.sessionId,
          memberId: auth.memberId,
          ok: decoded.value.ok,
          ...(decoded.value.result !== undefined ? { result: decoded.value.result } : {}),
          ...(decoded.value.error !== undefined ? { error: decoded.value.error } : {}),
          ...(decoded.value.code !== undefined ? { code: decoded.value.code } : {}),
        });
        const accepted = submitted._tag === "commandResultAccepted" && submitted.accepted;
        return HttpServerResponse.jsonUnsafe(
          accepted
            ? { accepted: true, snapshot: submitted.snapshot }
            : { accepted: false, error: "Pending browser command not found for this session." },
          { status: accepted ? 200 : 404, headers: { "cache-control": "no-store" } },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH, (request) =>
      Effect.gen(function* () {
        const auth = yield* authenticateClientBrowser(request);
        if (!auth.ok) return answer(auth.status);
        const raw = yield* readJsonBody(request, CLIENT_BROWSER_CONTROL_MAX_BYTES);
        if (!raw.ok) return answer(raw.status);
        const decoded = decodeClientBrowserDisconnectBody(raw.value);
        if (Option.isNone(decoded)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "Invalid disconnect payload. Expected sessionId." },
            { status: 400, headers: { "cache-control": "no-store" } },
          );
        }
        const outcome = yield* clientBrowser
          .disconnectOwnedSession(decoded.value.sessionId, auth.memberId)
          .pipe(
            Effect.map((snap) => ({ ok: true as const, snapshot: snap })),
            Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
          );
        if (!outcome.ok) {
          return HttpServerResponse.jsonUnsafe(
            { error: outcome.error.message },
            {
              status: outcome.error.reason === "refused" ? 403 : 400,
              headers: { "cache-control": "no-store" },
            },
          );
        }
        return HttpServerResponse.jsonUnsafe(
          { ok: true, snapshot: outcome.snapshot },
          { status: 200, headers: { "cache-control": "no-store" } },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("GET", OPENBOT_BROWSER_EXTENSION_X_RULES_PATH, (request) =>
      Effect.gen(function* () {
        const bearer = bearerToken(request.headers["authorization"]);
        let authorized = false;
        if (bearer !== null) {
          const verified = yield* clientBrowser.verifyConnectionToken(bearer);
          if (verified !== null) {
            authorized = true;
          }
        }
        if (!authorized && Option.isSome(maybeAuth)) {
          const session = yield* maybeAuth.value
            .authenticateHttpRequest(request)
            .pipe(Effect.option);
          if (Option.isSome(session)) {
            authorized = true;
          }
        }
        if (!authorized) return answer(401);
        const hash = yield* Effect.promise(() => xPageRulesHash(X_PAGE_RULES_DEFAULT));
        const url = new URL(request.url, "http://localhost");
        const same = url.searchParams.get("hash") === hash;
        return HttpServerResponse.jsonUnsafe(
          { hash, rules: same ? null : X_PAGE_RULES_DEFAULT },
          {
            status: 200,
            headers: { "cache-control": "private, max-age=300" },
          },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("GET", OPENBOT_MOBILE_BRIDGE_INSTALL_PATH, () =>
      Effect.gen(function* () {
        // Always derive the install origin from trusted server configuration, never raw X-Forwarded-Host.
        const origin = yield* mobileBridge
          .resolveInstallBaseUrl()
          .pipe(Effect.orElseSucceed(() => mobileBridge.installBaseUrl()));
        return HttpServerResponse.text(mobileBridge.renderInstallScript(origin), {
          status: 200,
          contentType: "text/x-shellscript; charset=utf-8",
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_MOBILE_BRIDGE_REDEEM_PATH, (request) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const rateKey = `mobile-install:${Option.getOrNull(request.remoteAddress) ?? "local"}`;
        const win = windows.get(rateKey);
        if (win && now - win.since < 60_000) {
          if (++win.count > 30) return answer(429);
        } else {
          windows.delete(rateKey);
          if (windows.size >= 100_000) {
            const oldest = windows.keys().next();
            if (!oldest.done) windows.delete(oldest.value);
          }
          windows.set(rateKey, { since: now, count: 1 });
        }

        const headerToken = bearerToken(request.headers["authorization"]);
        let token = headerToken ?? "";
        let hostName: string | null = null;
        if (!token) {
          const length = Number(request.headers["content-length"] ?? "0");
          if (!Number.isFinite(length) || length > MOBILE_INSTALL_REDEEM_MAX_BYTES) {
            return answer(413);
          }
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(
              HttpIncomingMessage.MaxBodySize,
              ByteSize.bytes(MOBILE_INSTALL_REDEEM_MAX_BYTES),
            ),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > MOBILE_INSTALL_REDEEM_MAX_BYTES) {
            return answer(413);
          }
          const rawText = Buffer.from(body.value).toString("utf8").trim();
          const parsed = rawText
            ? yield* Effect.try({
                try: () => parseJsonUnknown(rawText),
                catch: () => null,
              }).pipe(Effect.orElseSucceed(() => null))
            : null;
          if (
            parsed === null ||
            typeof parsed !== "object" ||
            Array.isArray(parsed) ||
            typeof (parsed as Record<string, unknown>).token !== "string"
          ) {
            return HttpServerResponse.jsonUnsafe(
              { valid: false, error: "Request body must be JSON containing a string token." },
              { status: 400, headers: { "cache-control": "no-store" } },
            );
          }
          const rec = parsed as Record<string, unknown>;
          token = String(rec.token).trim();
          if (typeof rec.hostName === "string" && rec.hostName.trim().length > 0) {
            hostName = rec.hostName.trim();
          }
        }
        if (!token) {
          return HttpServerResponse.jsonUnsafe(
            { valid: false, error: "Install token is required." },
            { status: 400, headers: { "cache-control": "no-store" } },
          );
        }
        const outcome = yield* mobileBridge.consumeInstallToken(token);
        if (!outcome.valid) {
          return HttpServerResponse.jsonUnsafe(
            { valid: false, error: "Install token is invalid, expired, or already used." },
            { status: 401, headers: { "cache-control": "no-store" } },
          );
        }
        return HttpServerResponse.jsonUnsafe(
          {
            valid: true,
            id: outcome.id,
            label: outcome.label,
            hostName: hostName ?? outcome.hostName,
            createdAt: outcome.createdAt,
          },
          { status: 200, headers: { "cache-control": "no-store" } },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("GET", OPENBOT_GOOGLE_APPS_OAUTH_CALLBACK_PATH, (request) =>
      Effect.gen(function* () {
        const url = new URL(request.url, "http://localhost");
        const errorParam = url.searchParams.get("error");
        if (errorParam) {
          return HttpServerResponse.text(
            `<!doctype html><html><body><h2>Google Apps Sign-In Cancelled</h2><p>${errorParam.replace(/[<>&"]/gu, "")}</p></body></html>`,
            {
              status: 400,
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store" },
            },
          );
        }
        const code = url.searchParams.get("code")?.trim() ?? "";
        const state = url.searchParams.get("state")?.trim() ?? "";
        if (!code || !state) {
          return HttpServerResponse.text(
            "<!doctype html><html><body><h2>Missing OAuth parameters</h2><p>Missing code or state.</p></body></html>",
            {
              status: 400,
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store" },
            },
          );
        }
        const outcome = yield* googleApps.handleOAuthCallback({ code, state }).pipe(
          Effect.map(() => ({ ok: true as const })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, message: error.message })),
        );
        if (!outcome.ok) {
          const safeMsg = outcome.message.replace(/[<>&"]/gu, "");
          return HttpServerResponse.text(
            `<!doctype html><html><body><h2>Google Apps Sign-In Failed</h2><p>${safeMsg}</p></body></html>`,
            {
              status: 400,
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store" },
            },
          );
        }
        return HttpServerResponse.text(
          "<!doctype html><html><body><h2>Google Apps Connected</h2><p>You can close this window and return to OpenBot.</p><script>window.close();</script></body></html>",
          {
            status: 200,
            contentType: "text/html; charset=utf-8",
            headers: { "cache-control": "no-store" },
          },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("GET", OPENBOT_OUTLOOK_OAUTH_CALLBACK_PATH, (request) =>
      Effect.gen(function* () {
        const url = new URL(request.url, "http://localhost");
        const errorParam = url.searchParams.get("error");
        if (errorParam) {
          return HttpServerResponse.text(
            `<!doctype html><html><body><h2>Outlook Sign-In Cancelled</h2><p>${errorParam.replace(/[<>&"]/gu, "")}</p></body></html>`,
            {
              status: 400,
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store" },
            },
          );
        }
        const code = url.searchParams.get("code")?.trim() ?? "";
        const state = url.searchParams.get("state")?.trim() ?? "";
        if (!code || !state) {
          return HttpServerResponse.text(
            "<!doctype html><html><body><h2>Missing OAuth parameters</h2><p>Missing code or state.</p></body></html>",
            {
              status: 400,
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store" },
            },
          );
        }
        const outcome = yield* outlook.handleOAuthCallback({ code, state }).pipe(
          Effect.map(() => ({ ok: true as const })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, message: error.message })),
        );
        if (!outcome.ok) {
          const safeMsg = outcome.message.replace(/[<>&"]/gu, "");
          return HttpServerResponse.text(
            `<!doctype html><html><body><h2>Outlook Sign-In Failed</h2><p>${safeMsg}</p></body></html>`,
            {
              status: 400,
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store" },
            },
          );
        }
        return HttpServerResponse.text(
          "<!doctype html><html><body><h2>Outlook Connected</h2><p>You can close this window and return to OpenBot.</p><script>window.close();</script></body></html>",
          {
            status: 200,
            contentType: "text/html; charset=utf-8",
            headers: { "cache-control": "no-store" },
          },
        );
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(500)))),
    );

    yield* router.add("POST", OPENBOT_GITHUB_WEBHOOK_PATH, (request) =>
      Effect.gen(function* () {
        if (safeMode.isActive()) return answer(503);
        const now = yield* Clock.currentTimeMillis;
        const ghKey = `github:${Option.getOrNull(request.remoteAddress) ?? "local"}`;
        const ghWin = windows.get(ghKey);
        if (ghWin && now - ghWin.since < 60_000) {
          if (++ghWin.count > 600) return answer(429);
        } else {
          windows.delete(ghKey);
          if (windows.size >= 100_000) {
            const oldest = windows.keys().next();
            if (!oldest.done) windows.delete(oldest.value);
          }
          windows.set(ghKey, { since: now, count: 1 });
        }
        const length = Number(request.headers["content-length"] ?? "0");
        if (!Number.isFinite(length) || length > maxBytes) return answer(413);
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
          Effect.option,
        );
        if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
        const bytes = new Uint8Array(body.value);
        if (!github.verifyWebhook(bytes, request.headers["x-hub-signature-256"])) {
          return answer(401);
        }
        const event = request.headers["x-github-event"] ?? "";
        const deliveryId = request.headers["x-github-delivery"] ?? "";
        if (!event || !deliveryId) return answer(400);
        const parsed = yield* Effect.try({
          try: () => parseJsonUnknown(Buffer.from(bytes).toString("utf8")),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (parsed === null) return answer(400);
        const outcome = yield* workflows.runtime.receiveGitHub({
          event,
          deliveryId,
          body: parsed,
        });
        if (outcome.kind === "unwatched") {
          return answer(404);
        }
        return answer(202);
      }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
    );

    const handleSlackIngress = Effect.fn("OpenBotWebhookRoute.handleSlackIngress")(
      function* (request: HttpServerRequest.HttpServerRequest) {
        if (safeMode.isActive()) return answer(503);
        const { connectionId } = yield* HttpRouter.params;
        if (!connectionId) return answer(404);
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
          Effect.option,
        );
        if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
        const result = yield* messaging.receiveSlackWebhook(
          connectionId,
          new Uint8Array(body.value),
          request.headers,
        );
        return result.body
          ? HttpServerResponse.jsonUnsafe(result.body, { status: result.status })
          : answer(result.status);
      },
      Effect.catchCause(() => Effect.succeed(answer(503))),
    );

    yield* router.add("POST", "/api/openbot/messaging/slack/:connectionId", handleSlackIngress, {
      redactedParams: ["connectionId"],
    });
    yield* router.add(
      "POST",
      "/api/openbot/messaging/slack/:connectionId/interactivity",
      handleSlackIngress,
      { redactedParams: ["connectionId"] },
    );

    yield* router.add(
      "POST",
      "/api/openbot/messaging/telegram/:connectionId",
      (request) =>
        Effect.gen(function* () {
          if (safeMode.isActive()) return answer(503);
          const { connectionId } = yield* HttpRouter.params;
          if (!connectionId) return answer(404);
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
          const result = yield* messaging.receiveTelegramWebhook(
            connectionId,
            new Uint8Array(body.value),
            request.headers["x-telegram-bot-api-secret-token"],
          );
          return answer(result.status);
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["connectionId"] },
    );

    yield* router.add(
      "GET",
      "/api/openbot/messaging/whatsapp/:connectionId",
      (request) =>
        Effect.gen(function* () {
          const { connectionId } = yield* HttpRouter.params;
          if (!connectionId) return answer(404);
          const url = new URL(request.url, "http://localhost");
          const challenge = messaging.verifyWhatsAppChallenge(
            connectionId,
            url.searchParams.get("hub.mode"),
            url.searchParams.get("hub.verify_token"),
            url.searchParams.get("hub.challenge"),
          );
          return challenge ? HttpServerResponse.text(challenge, { status: 200 }) : answer(403);
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["connectionId"] },
    );

    yield* router.add(
      "POST",
      "/api/openbot/messaging/whatsapp/:connectionId",
      (request) =>
        Effect.gen(function* () {
          if (safeMode.isActive()) return answer(503);
          const { connectionId } = yield* HttpRouter.params;
          if (!connectionId) return answer(404);
          const body = yield* request.arrayBuffer.pipe(
            Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
            Effect.option,
          );
          if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
          const result = yield* messaging.receiveWhatsAppWebhook(
            connectionId,
            new Uint8Array(body.value),
            request.headers["x-hub-signature-256"],
          );
          return answer(result.status);
        }).pipe(Effect.catchCause(() => Effect.succeed(answer(503)))),
      { redactedParams: ["connectionId"] },
    );
    const receiveWebhook = Effect.fn("OpenBotWebhookRoute.receiveWebhook")(
      function* (
        request: HttpServerRequest.HttpServerRequest,
        routeId: string | undefined,
        pathToken: string | null,
      ) {
        if (safeMode.isActive()) return answer(503);
        if (!routeId || !protocol.WEBHOOK_ROUTE_ID_PATTERN.test(routeId)) return answer(404);
        const length = Number(request.headers["content-length"] ?? "0");
        if (!Number.isFinite(length) || length > maxBytes) return answer(413);
        const mediaType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
        const form = mediaType === FORM_MEDIA_TYPE;
        if (mediaType !== "application/json" && !form) return answer(415);
        const now = yield* Clock.currentTimeMillis;
        const deliveryId = yield* random.uuidV4();
        const signed = signedHeaders(
          request.headers,
          pathToken,
          Math.floor(now / 1000),
          deliveryId,
        );
        if (!signed) return answer(401);
        if (form && signed.format !== protocol.URL_TOKEN_WEBHOOK_FORMAT) return answer(415);
        if (!webhooks.enabled) return answer(403);
        if (!webhooks.routines.routes.find(routeId)) return answer(404);

        const key = `${routeId}:${Option.getOrNull(request.remoteAddress)}`;
        const current = windows.get(key);
        if (current && now - current.since < 60_000) {
          if (++current.count > 600) return answer(429);
        } else {
          windows.delete(key);
          if (windows.size >= 100_000) {
            const oldest = windows.keys().next();
            if (!oldest.done) windows.delete(oldest.value);
          }
          windows.set(key, { since: now, count: 1 });
        }
        const body = yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
          Effect.option,
        );
        if (Option.isNone(body) || body.value.byteLength > maxBytes) return answer(413);
        const events = yield* webhooks.open;
        const { status } = yield* events.receive({
          routeId,
          ...signed,
          body: new Uint8Array(body.value),
          ...(form ? { bodyType: protocol.WEBHOOK_FORM_BODY } : {}),
        });
        return answer(signed.format !== undefined && status == 202 ? 200 : status);
      },
      Effect.catchCause(() => Effect.succeed(answer(503))),
    );

    yield* router.add(
      "POST",
      `${protocol.WEBHOOK_EVENTS_PATH}/:routeId`,
      (request) =>
        Effect.gen(function* () {
          const { routeId } = yield* HttpRouter.params;
          return yield* receiveWebhook(request, routeId, null);
        }),
      { redactedParams: ["routeId"] },
    );

    yield* router.add(
      "POST",
      `${protocol.WEBHOOK_EVENTS_PATH}/:routeId/:token`,
      (request) =>
        Effect.gen(function* () {
          const { routeId, token } = yield* HttpRouter.params;
          return yield* receiveWebhook(request, routeId, token ?? null);
        }),
      { redactedParams: ["routeId", "token"] },
    );
  }),
).pipe(Layer.provide(SecureRandom.layerWebCrypto));
