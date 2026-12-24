// oxlint-disable-next-line effecttsgo/node-builtin-import -- Streaming Proton Pass CLI runner mirrors upstream proton-pass-driver.ts.
import * as NodeChildProcess from "node:child_process";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotLinkAccountStatus,
  OpenBotOnePasswordStatus,
  OpenBotProtonPassStatus,
  OpenBotVaultAction,
  OpenBotVaultCardBrand,
  OpenBotVaultResult,
  OpenBotVaultSecretField,
  OpenBotVaultSecretRequest,
  OpenBotVaultSecretRequestKind,
  OpenBotVaultSnapshot,
} from "@t3tools/contracts/openbotVault";
import {
  BitwardenConnectorService,
  BitwardenConnectorStore,
  PasswordVaultError,
  VaultService,
  VaultStore,
  decodeVaultSaveInput,
  decodeVaultSecretRequest,
  parseLoginCsv,
  passwordVaultRouter,
  redactRoutineError as redactText,
  unzipSync,
  websiteMatchesOrigin,
} from "@t3tools/openbot-vendor";
import { registerSecretValue, registerSecretValues } from "@t3tools/openbot-vendor/mcp-access";
import {
  EncryptedRecordStore,
  OnePasswordConnectorService,
  OnePasswordConnectorStore,
  OnePasswordOperationError,
  PasswordManagerError,
  PasswordManagersService,
  ProtonPassDriver,
  type OnePasswordClient,
  type OnePasswordCliRunner,
  type ProtonPassCliResult,
  type ProtonPassCliRunner,
  type SecretCipher,
  downloadArchive,
  installOnePasswordCli,
  installedManagedCli,
  managedProtonPassCli,
  passwordManagerFailure,
  protonPassRecordSchema,
  type ProtonPassRecord,
  type RuntimeTarget,
} from "@t3tools/openbot-vendor/password-managers";
import { twoStepKeySecret } from "@t3tools/openbot-vendor/vault";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { getDomain } from "tldts";
import { z } from "zod";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import type { AppendAuditInput } from "./BotAdminPolicies.ts";
import { routineCipher } from "./routineCipher.ts";

const DEFAULT_SECRET_APPROVAL_TIMEOUT_MS = 120_000;
const VAULT_SECRET_TTL_MS = 30 * 60_000;
const LINK_CARD_TTL_MS = 15 * 60_000;
const VAULT_SECRET_CLEANUP_INTERVAL = Duration.minutes(15);
export const VAULT_CSV_LIMIT = 4 * 1024 * 1024;
const VAULT_IMPORT_CSV_LIMIT = 1_048_576;
const PROTON_PASS_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export const LINK_CARD_ID_PREFIX = "link:";
const LINK_AUTH_URL = "https://login.link.com";
const LINK_API_URL = "https://api.link.com";
const LINK_CLIENT_ID = "lwlpk_U7Qy7ThG69STZk";
const LINK_CLIENT_HINT = "OpenBot";
const LINK_SCOPE = "userinfo:read payment_methods.agentic";
const LINK_DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const LINK_SLOW_DOWN_MS = 5_000;
const LINK_REQUEST_TIMEOUT_MS = 30_000;
const LINK_REFRESH_MARGIN_MS = 60_000;
const LINK_APPROVAL_POLL_MS = 2_000;
const LINK_APPROVAL_TIMEOUT_MS = 5 * 60_000;
const LINK_ENVELOPE_MAX_BYTES = 64 * 1024;
const LINK_WAITING_STATES = new Set(["created", "pending_approval"]);

type LinkFetch = (url: string, init: RequestInit) => Promise<Response>;

interface LinkDeviceCode {
  readonly deviceCode: string;
  readonly verificationUrl: string;
  readonly expiresAt: number;
  readonly intervalMs: number;
}

interface LinkTokenSet {
  readonly accessToken: string;
  readonly accessTokenExpiresAt: number | null;
  readonly refreshToken: string | null;
}

interface LinkAccountRecord extends LinkTokenSet {
  readonly email: string | null;
}

class LinkAuthError extends Schema.TaggedError<LinkAuthError>()("LinkAuthError", {
  failure: Schema.Literals(["denied", "expired", "refresh_rejected", "unreachable", "unexpected"]),
  message: Schema.String,
}) {}

const isLinkAuthError = Schema.is(LinkAuthError);

class LinkOperationError extends Schema.TaggedError<LinkOperationError>()("LinkOperationError", {
  cause: Schema.Defect(),
}) {}

export class LinkWalletError extends Schema.TaggedError<LinkWalletError>()("LinkWalletError", {
  message: Schema.String,
}) {}

export interface LinkPaymentRequest {
  readonly amount: number;
  readonly currency?: string | undefined;
  readonly merchantName: string;
  readonly merchantUrl: string;
  readonly context: string;
}

export type LinkPaymentResult =
  | {
      readonly status: "approved";
      readonly cardId: string;
      readonly brand: string | null;
      readonly last4: string;
      readonly expMonth: number;
      readonly expYear: number;
      readonly validUntil: string | null;
    }
  | {
      readonly status: "denied" | "expired" | "requires_action" | "failed";
      readonly detail: string | null;
    };

export interface LinkCardSecret {
  readonly number: string;
  readonly securityCode: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly nameOnCard: string;
}

export interface LinkCard {
  readonly secret: LinkCardSecret;
  readonly merchantUrl: string;
  readonly brand?: string | null;
  readonly validUntil?: string | null;
}

export interface RequestLinkPaymentInput extends LinkPaymentRequest {
  readonly agentId: string;
}

export type BotVaultScope = "local" | "host";

export interface BotVaultRemoteHostBridge {
  readonly supportsCapability: (serverId: string, capability: string) => boolean;
  readonly list: (serverId: string) => Effect.Effect<OpenBotVaultSnapshot, OpenBotChannelError>;
  readonly save: (
    serverId: string,
    item: unknown,
  ) => Effect.Effect<OpenBotVaultSnapshot, OpenBotChannelError>;
  readonly delete: (
    serverId: string,
    id: string,
  ) => Effect.Effect<OpenBotVaultSnapshot, OpenBotChannelError>;
  readonly reveal: (
    serverId: string,
    request: { readonly id: string; readonly field: OpenBotVaultSecretField },
  ) => Effect.Effect<string, OpenBotChannelError>;
  readonly codes: (serverId: string) => Effect.Effect<
    {
      readonly codes: ReadonlyArray<{
        readonly id: string;
        readonly code: string;
        readonly period: number;
        readonly remainingMs: number;
      }>;
    },
    OpenBotChannelError
  >;
  readonly importCsv: (
    serverId: string,
    csv: string,
  ) => Effect.Effect<
    {
      readonly imported: number;
      readonly skipped: number;
      readonly snapshot: OpenBotVaultSnapshot;
    },
    OpenBotChannelError
  >;
  readonly reset: (serverId: string) => Effect.Effect<OpenBotVaultSnapshot, OpenBotChannelError>;
}

const linkOAuthText = z.string().min(1).optional().catch(undefined);
const linkOAuthCount = z
  .union([z.number().finite(), z.string().regex(/^\d+$/u).transform(Number)])
  .optional()
  .catch(undefined);

const linkOAuthAnswerSchema = z.object({
  error: linkOAuthText,
  error_description: linkOAuthText,
  device_code: linkOAuthText,
  verification_uri_complete: linkOAuthText,
  expires_in: linkOAuthCount,
  interval: linkOAuthCount,
  access_token: linkOAuthText,
  refresh_token: linkOAuthText,
});
type LinkOAuthAnswer = z.infer<typeof linkOAuthAnswerSchema>;

const linkAccountRecordSchema = z.object({
  accessToken: z.string().min(1),
  accessTokenExpiresAt: z.number().nullable(),
  refreshToken: z.string().min(1).nullable(),
  email: z.string().nullable(),
});
const linkEnvelopeSchema = z.object({ version: z.literal(1), record: z.string() });
const linkUserInfoSchema = z.object({ email: z.string().nullish() });
const linkPaymentDetailsSchema = z.object({
  payment_details: z.array(z.object({ id: z.string().min(1), is_default: z.boolean().nullish() })),
});
const linkSpendRequestSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  approval_url: z.string().nullish(),
  merchant_url: z.string().nullish(),
});
const linkApprovalLinkSchema = z.object({ approval_link: z.string() });
const linkCardSchema = z.object({
  number: z.string().regex(/^\d{12,19}$/u),
  cvc: z.string().nullish(),
  brand: z.string().nullish(),
  exp_month: z.coerce.number().int().min(1).max(12),
  exp_year: z.coerce.number().int(),
  valid_until: z.string().nullish(),
  billing_address: z.object({ name: z.string().nullish() }).nullish(),
});
const linkSpendRequestWithCardSchema = linkSpendRequestSchema.extend({
  card: linkCardSchema.nullish(),
});
const linkApiErrorSchema = z.object({
  error: z.union([
    z.string(),
    z.object({ message: z.string().optional(), code: z.string().optional() }),
  ]),
});

const isLinkPage = (address: string): boolean => {
  try {
    const url = new URL(address);
    return (
      url.protocol === "https:" &&
      (url.hostname === "link.com" || url.hostname.endsWith(".link.com"))
    );
  } catch {
    return false;
  }
};

const httpsHost = (address: string): string | null => {
  try {
    const url = new URL(address);
    return url.protocol === "https:" ? url.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};

const sameSite = (address: string, merchantHost: string): boolean => {
  const host = httpsHost(address);
  if (!host) return false;
  const domain = getDomain(host, { allowPrivateDomains: true });
  return domain !== null && domain === getDomain(merchantHost, { allowPrivateDomains: true });
};

const isOnLinkMerchant = (merchantUrl: string, address: string): boolean => {
  const merchantHost = httpsHost(merchantUrl);
  if (!merchantHost) return false;
  if (sameSite(address, merchantHost)) return true;
  const addressHost = httpsHost(address);
  if (!addressHost) return false;
  return websiteMatchesOrigin({ url: merchantUrl, autofill: "anywhere" }, address);
};

const normalizeLinkCardBrand = (brand: string | null | undefined): OpenBotVaultCardBrand | null => {
  const normalized =
    brand
      ?.trim()
      .toLowerCase()
      .replace(/[\s_-]+/gu, "") ?? "";
  if (normalized === "visa") return "visa";
  if (normalized === "mastercard") return "mastercard";
  if (normalized === "amex" || normalized === "americanexpress") return "amex";
  if (normalized === "discover") return "discover";
  return null;
};

const registerCardNumberSecrets = (number: string): void => {
  const digits = number.replace(/[^0-9]/gu, "");
  if (!digits) return;
  registerSecretValues([
    digits,
    digits.replace(/(\d{4})(?=\d)/gu, "$1 "),
    digits.replace(/(\d{4})(?=\d)/gu, "$1-"),
  ]);
};

const registerTokenSecrets = (tokens: Pick<LinkTokenSet, "accessToken" | "refreshToken">): void => {
  registerSecretValue(tokens.accessToken);
  if (tokens.refreshToken) registerSecretValue(tokens.refreshToken);
};

const linkUnreachable = (cause: unknown): LinkAuthError =>
  new LinkAuthError({
    failure: "unreachable",
    message: `OpenBot cannot reach Link: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const linkUnexpected = (detail: string): LinkAuthError =>
  new LinkAuthError({
    failure: "unexpected",
    message: `Link sent an unexpected answer: ${detail}`,
  });

const linkFlowError = (code: string, body: LinkOAuthAnswer | null): LinkAuthError => {
  switch (code) {
    case "access_denied":
    case "authorization_failed":
      return new LinkAuthError({ failure: "denied", message: "The Link sign-in was refused." });
    case "expired_token":
      return new LinkAuthError({
        failure: "expired",
        message: "The Link sign-in expired. Connect Link again.",
      });
    case "refresh_rejected":
      return new LinkAuthError({
        failure: "refresh_rejected",
        message: "The Link connection expired. Connect Link again.",
      });
    default:
      return linkUnexpected([code, body?.error_description].filter(Boolean).join(": "));
  }
};

const linkTokenSet = (body: LinkOAuthAnswer, now: number): LinkTokenSet => {
  const accessToken = body.access_token;
  if (!accessToken) throw linkUnexpected("token");
  return {
    accessToken,
    accessTokenExpiresAt: body.expires_in === undefined ? null : now + body.expires_in * 1_000,
    refreshToken: body.refresh_token ?? null,
  };
};

const linkApiMessage = (data: unknown): string => {
  const parsed = linkApiErrorSchema.safeParse(data);
  if (!parsed.success) return "";
  const error = parsed.data.error;
  const message = typeof error === "string" ? error : (error.message ?? error.code);
  return message ? `, ${message}` : "";
};

const linkCall = <T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Effect.Effect<T, LinkOperationError> =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) => new LinkOperationError({ cause }),
  });

const linkDecode = <T>(operation: () => T): Effect.Effect<T, LinkOperationError> =>
  Effect.try({
    try: operation,
    catch: (cause) => new LinkOperationError({ cause }),
  });

const linkPostForm = Effect.fn("Link.postForm")(function* (
  fetchFn: LinkFetch,
  url: string,
  fields: Record<string, string>,
): Effect.fn.Return<LinkOAuthAnswer, LinkOperationError> {
  const timeout = AbortSignal.timeout(LINK_REQUEST_TIMEOUT_MS);
  const response = yield* linkCall((fiberSignal) =>
    fetchFn(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.any([timeout, fiberSignal]),
    }),
  ).pipe(Effect.mapError(({ cause }) => new LinkOperationError({ cause: linkUnreachable(cause) })));
  const json = yield* linkCall(() => response.json()).pipe(Effect.orElseSucceed(() => null));
  const answer = linkOAuthAnswerSchema.safeParse(json);
  if (!answer.success) {
    return yield* new LinkOperationError({ cause: linkUnexpected(`HTTP ${response.status}`) });
  }
  if (!response.ok && !answer.data.error) {
    return { ...answer.data, error: `HTTP ${response.status}` };
  }
  return answer.data;
});

const requestLinkDeviceCode = Effect.fn("Link.requestDeviceCode")(function* (options: {
  readonly fetch: LinkFetch;
  readonly hostname: string;
  readonly now: () => number;
  readonly pollIntervalOverrideMs?: number;
}): Effect.fn.Return<LinkDeviceCode, LinkOperationError> {
  const body = yield* linkPostForm(options.fetch, `${LINK_AUTH_URL}/device/code`, {
    client_id: LINK_CLIENT_ID,
    scope: LINK_SCOPE,
    connection_label: `${LINK_CLIENT_HINT} on ${options.hostname}`,
    client_hint: LINK_CLIENT_HINT,
  });
  if (body.error) {
    return yield* new LinkOperationError({ cause: linkFlowError(body.error, body) });
  }
  const {
    device_code: deviceCode,
    verification_uri_complete: verificationUrl,
    expires_in: expiresIn,
  } = body;
  if (!deviceCode || !verificationUrl || !isLinkPage(verificationUrl) || expiresIn === undefined) {
    return yield* new LinkOperationError({ cause: linkUnexpected("device code") });
  }
  return {
    deviceCode,
    verificationUrl,
    expiresAt: options.now() + expiresIn * 1_000,
    intervalMs: options.pollIntervalOverrideMs ?? Math.max(1, body.interval ?? 5) * 1_000,
  };
});

const pollLinkDeviceToken = Effect.fn("Link.pollDeviceToken")(function* (options: {
  readonly fetch: LinkFetch;
  readonly now: () => number;
  readonly device: LinkDeviceCode;
  readonly slowDownMs?: number;
}): Effect.fn.Return<LinkTokenSet, LinkOperationError> {
  let intervalMs = options.device.intervalMs;
  const slowDownMs = options.slowDownMs ?? LINK_SLOW_DOWN_MS;
  for (;;) {
    if (intervalMs > 0) {
      yield* Effect.sleep(Duration.millis(intervalMs));
    } else {
      yield* Effect.yieldNow;
    }
    if (options.now() >= options.device.expiresAt) {
      return yield* new LinkOperationError({ cause: linkFlowError("expired_token", null) });
    }
    const result = yield* linkPostForm(options.fetch, `${LINK_AUTH_URL}/device/token`, {
      grant_type: LINK_DEVICE_GRANT,
      device_code: options.device.deviceCode,
      client_id: LINK_CLIENT_ID,
    }).pipe(Effect.result);
    if (Result.isFailure(result)) {
      const error = result.failure.cause;
      if (isLinkAuthError(error) && error.failure === "unreachable") continue;
      return yield* result.failure;
    }
    const body = result.success;
    if (body.error === "authorization_pending") continue;
    if (body.error === "slow_down") {
      intervalMs += slowDownMs;
      continue;
    }
    if (body.error) {
      return yield* new LinkOperationError({ cause: linkFlowError(body.error, body) });
    }
    return yield* linkDecode(() => linkTokenSet(body, options.now()));
  }
});

const refreshLinkToken = Effect.fn("Link.refreshToken")(function* (options: {
  readonly fetch: LinkFetch;
  readonly now: () => number;
  readonly refreshToken: string;
}): Effect.fn.Return<LinkTokenSet, LinkOperationError> {
  const body = yield* linkPostForm(options.fetch, `${LINK_AUTH_URL}/device/token`, {
    grant_type: "refresh_token",
    refresh_token: options.refreshToken,
    client_id: LINK_CLIENT_ID,
  });
  if (body.error) {
    const failure = body.error === "invalid_grant" ? "refresh_rejected" : body.error;
    return yield* new LinkOperationError({ cause: linkFlowError(failure, body) });
  }
  return yield* linkDecode(() => linkTokenSet(body, options.now()));
});

const revokeLinkToken = Effect.fn("Link.revokeToken")(function* (options: {
  readonly fetch: LinkFetch;
  readonly token: string;
}): Effect.fn.Return<void, LinkOperationError> {
  const body = yield* linkPostForm(options.fetch, `${LINK_AUTH_URL}/device/revoke`, {
    client_id: LINK_CLIENT_ID,
    token: options.token,
  });
  if (body.error) {
    return yield* new LinkOperationError({ cause: linkFlowError(body.error, body) });
  }
});

interface LinkHttpResponse {
  readonly status: number;
  readonly data: unknown;
}

const parseLinkAnswer = <T>(
  schema: z.ZodType<T>,
  response: LinkHttpResponse,
  what: string,
): Effect.Effect<T, LinkOperationError> =>
  linkDecode(() => {
    if (response.status < 200 || response.status >= 300) {
      if (response.status === 401) {
        throw new Error("The Link connection expired. Connect Link again.");
      }
      throw linkUnexpected(`${what}: HTTP ${response.status}${linkApiMessage(response.data)}`);
    }
    const parsed = schema.safeParse(response.data);
    if (!parsed.success) throw linkUnexpected(what);
    return parsed.data;
  });

const isLinkUnreachable = (error: LinkOperationError): boolean =>
  isLinkAuthError(error.cause) && error.cause.failure === "unreachable";

const toLinkWalletError = (error: LinkOperationError): LinkWalletError => {
  const cause = error.cause;
  return new LinkWalletError({
    message: redactText(cause instanceof Error ? cause.message : String(cause)),
  });
};

const registerVaultSaveSecrets = (input: ReturnType<typeof decodeVaultSaveInput>): void => {
  if (input.kind === "login") {
    if (input.password !== null) {
      registerSecretValue(input.password, { allowShort: true });
    }
    const totpSecret = input.twoStepKey ? twoStepKeySecret(input.twoStepKey) : null;
    if (totpSecret) registerSecretValue(totpSecret);
    return;
  }
  if (input.kind === "card" && input.number !== null) {
    registerCardNumberSecrets(input.number);
    return;
  }
  if (input.kind === "apiKey" && input.key !== null) {
    registerSecretValue(input.key, { allowShort: true });
  }
};

const registerVaultRevealSecret = (field: OpenBotVaultSecretField, value: string): void => {
  if (field === "securityCode") return;
  if (field === "number") {
    registerCardNumberSecrets(value);
    return;
  }
  registerSecretValue(value, { allowShort: field === "password" || field === "key" });
};

const registerVaultCsvSecrets = (csv: string): void => {
  try {
    const { logins } = parseLoginCsv(csv);
    registerSecretValues(
      logins.map((login) => login.password),
      { allowShort: true },
    );
    registerSecretValues(
      logins.flatMap(({ twoStepKey }) => [twoStepKey, twoStepKeySecret(twoStepKey) ?? ""]),
    );
  } catch {
    // Let VaultService.importCsv report parse failures.
  }
};

export interface RegisterLinkPaymentCardInput {
  readonly cardId: string;
  readonly agentId: string;
  readonly merchantName: string;
  readonly merchantUrl: string;
  readonly amount: number;
  readonly currency: string;
  readonly ttlMs?: number;
  readonly secret?: {
    readonly number: string;
    readonly nameOnCard: string;
    readonly expMonth: number;
    readonly expYear: number;
    readonly securityCode: string;
    readonly brand?: OpenBotVaultCardBrand | null;
    readonly last4?: string;
  };
}

interface EphemeralLinkCard {
  readonly cardId: string;
  readonly agentId: string;
  readonly merchantName: string;
  readonly merchantUrl: string;
  readonly merchantOrigin: string;
  readonly amount: number;
  readonly currency: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly secret?: RegisterLinkPaymentCardInput["secret"];
  readonly approvedFrames: Map<string, Set<string>>;
}

const isLinkCardId = (itemId: string): boolean =>
  itemId.startsWith("link_card_") || itemId.startsWith(LINK_CARD_ID_PREFIX);

const runProtonPassCliStream = (baseEnv: NodeJS.ProcessEnv): ProtonPassCliRunner => {
  return (executable, args, runOpts) => {
    const childEnv: NodeJS.ProcessEnv = {
      PROTON_PASS_NO_UPDATE_CHECK: "1",
      PROTON_PASS_DISABLE_TELEMETRY: "1",
    };
    for (const name of [
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "SystemRoot",
      "TEMP",
      "TMP",
      "TMPDIR",
      "PATH",
    ]) {
      if (baseEnv[name]) childEnv[name] = baseEnv[name];
    }
    Object.assign(childEnv, runOpts.env);
    return new Promise<ProtonPassCliResult>((resolve, reject) => {
      const child = NodeChildProcess.spawn(executable, [...args], {
        env: childEnv,
        signal: runOpts.signal,
        timeout: runOpts.timeoutMs,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const output = { stdout: "", stderr: "" };
      let size = 0;
      for (const stream of ["stdout", "stderr"] as const) {
        child[stream].setEncoding("utf8");
        child[stream].on("data", (text: string) => {
          size += text.length;
          if (size > PROTON_PASS_MAX_OUTPUT_BYTES) {
            child.kill();
            return;
          }
          output[stream] += text;
          runOpts.onOutput?.(text);
        });
      }
      child.once("error", (error) => reject(error));
      child.once("close", (code) => resolve({ code, ...output }));
    });
  };
};

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export interface RequestSecretApprovalInput {
  readonly kind: OpenBotVaultSecretRequestKind;
  readonly agentId: string;
  readonly website?: string | null;
  readonly itemId?: string | null;
  readonly label: string;
  readonly reason: string;
  readonly fields?: readonly string[];
  readonly timeoutMs?: number;
}

export interface SecretApprovalDecision {
  readonly approved: true;
  readonly requestId: string;
  readonly itemId: string | null;
  readonly manualSecret: string | null;
  readonly manualUsername: string | null;
  readonly saveToVault: boolean;
}

export interface ResolveZeroExposureLoginInput {
  readonly website: string;
  readonly itemId?: string | null;
  readonly agentId: string;
  readonly reason?: string;
  readonly timeoutMs?: number;
}

export interface ZeroExposureLoginResolution {
  readonly itemId: string | null;
  readonly website: string;
  readonly username: string;
  readonly hasPassword: boolean;
  readonly twoStepCode: string | null;
  readonly injectValues: {
    readonly username: string;
    readonly password: string;
    readonly totp: string | null;
  };
}

export interface ResolveZeroExposureCardInput {
  readonly itemId?: string | null;
  readonly website: string;
  readonly agentId: string;
  readonly frames?: readonly string[];
  readonly reason?: string;
  readonly timeoutMs?: number;
}

export interface ZeroExposureCardResolution {
  readonly itemId: string;
  readonly website: string;
  readonly label: string;
  readonly brand: OpenBotVaultCardBrand | null;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly injectValues: {
    readonly number: string;
    readonly nameOnCard: string;
    readonly expMonth: number;
    readonly expYear: number;
    readonly securityCode: string;
  };
}

export interface ResolveApprovedApiKeyInput {
  readonly name: string;
  readonly reason: string;
  readonly agentId: string;
  readonly timeoutMs?: number;
}

export interface ApprovedApiKeyResolution {
  readonly itemId: string | null;
  readonly name: string;
  readonly masked: string;
  readonly value: string;
  readonly source: "vault" | "manual";
}

export type VaultLoginProvider = "vault" | "bitwarden" | "1password" | "protonpass";

export interface VaultLoginMetadata {
  readonly id: string;
  readonly title: string;
  readonly site: string;
  readonly username: string;
  readonly hasPassword: boolean;
  readonly hasTwoStep: boolean;
  readonly provider: VaultLoginProvider;
}

const BITWARDEN_CLI_VERSION = "2026.11.1";
const BITWARDEN_CLI_ARCHIVES: Record<
  RuntimeTarget,
  { readonly name: string; readonly sha256: string }
> = {
  "darwin-arm64": {
    name: "bw-bit-macos-arm64",
    sha256: "0447a5c94b5893deb3fbe4f4ac02e8d811e2f9815c27d567d08b4fc70486cff1",
  },
  "darwin-x64": {
    name: "bw-bit-macos",
    sha256: "3a6960251682d428ca35bb74ebb43f80ae061a5df21651141aa23a8e0b90d0c5",
  },
  "linux-x64": {
    name: "bw-bit-linux",
    sha256: "4c074b8d7a4365075d6628a224f65f29e6797d806b0896850973997464346622",
  },
  "linux-arm64": {
    name: "bw-bit-linux-arm64",
    sha256: "6e85ed7939414a768a58aa40fff53e2ba79584bb7de73e47b97b206bfb532497",
  },
  "win32-x64": {
    name: "bw-bit-windows",
    sha256: "23a3e34fdd11ec30ad0f5c9f3f89275f26567c64b2cbf7bb9b3d059805afedd4",
  },
};
const EXTERNAL_URL_PROTOCOLS = new Set(["https:", "http:", "onepassword:"]);

const bitwardenExecutableName = (target: RuntimeTarget): "bw" | "bw.exe" =>
  target === "win32-x64" ? "bw.exe" : "bw";

const bitwardenArchiveUrl = (target: RuntimeTarget): string =>
  `https://github.com/bitwarden/clients/releases/download/cli-v${BITWARDEN_CLI_VERSION}/${BITWARDEN_CLI_ARCHIVES[target].name}-${BITWARDEN_CLI_VERSION}.zip`;

const sanitizeSecretFileName = (raw: string): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "secret";
};

const loginProviderForId = (loginId: string): VaultLoginProvider => {
  if (loginId.startsWith("bitwarden:")) return "bitwarden";
  if (loginId.startsWith("1password:")) return "1password";
  if (loginId.startsWith("proton:")) return "protonpass";
  return "vault";
};

const normalizeVaultSaveItem = (item: unknown): unknown => {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return item;
  const record = item as Record<string, unknown>;
  if ("agents" in record || !("agentIds" in record)) return item;
  const { agentIds, ...rest } = record;
  return { ...rest, agents: agentIds };
};

interface PendingSecretEntry {
  readonly request: OpenBotVaultSecretRequest;
  readonly deferred: Deferred.Deferred<SecretApprovalDecision, OpenBotChannelError>;
}

const runtimeTargetFor = (
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): RuntimeTarget | null => {
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "win32" && arch === "x64") return "win32-x64";
  return null;
};

const normalizeArch = (arch: string): string => {
  const lower = arch.trim().toLowerCase();
  if (lower === "aarch64") return "arm64";
  if (lower === "x86_64" || lower === "amd64") return "x64";
  return lower;
};

// Candidate Proton Pass CLI targets in preference order (native first, then emulation fallback where vendor ships a compatible x64 build).
const protonPassTargetsFor = (
  platform: NodeJS.Platform,
  arch: string,
): readonly RuntimeTarget[] => {
  const normalized = normalizeArch(arch);
  if (platform === "darwin") {
    if (normalized === "arm64") return ["darwin-arm64", "darwin-x64"];
    return ["darwin-x64"];
  }
  if (platform === "win32") {
    if (normalized === "x64" || normalized === "arm64") return ["win32-x64"];
    return [];
  }
  if (platform === "linux") {
    if (normalized === "arm64") return ["linux-arm64"];
    if (normalized === "x64") return ["linux-x64"];
    return [];
  }
  return [];
};

const protonPassManualInstallInstructions = (platform: NodeJS.Platform, arch: string): string => {
  const binary = platform === "win32" ? "pass-cli.exe" : "pass-cli";
  return `Automatic Proton Pass CLI install is not available for ${platform}/${arch}. Download ${binary} manually from https://protonpass.github.io/pass-cli/ (or https://proton.me/pass/download), place it in PATH, or configure a custom cliPath in Proton Pass settings.`;
};

const onePasswordInstallHintForPlatform = (platform: NodeJS.Platform): string => {
  switch (platform) {
    case "darwin":
      return "brew install --cask 1password-cli";
    case "win32":
      return "winget install AgileBits.1Password.CLI";
    default:
      return "sudo apt install 1password-cli (or sudo dnf install 1password-cli)";
  }
};

const decodeProtonPassRecord = Schema.decodeUnknownSync(protonPassRecordSchema);

const executableOnPath = Effect.fn("OpenBot.executableOnPath")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  executable: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) {
  const trimmed = executable.trim();
  if (!trimmed) return false;
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return yield* fs.exists(trimmed).pipe(Effect.orElseSucceed(() => false));
  }
  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = new Set([
    ...(env.PATH ?? "").split(delimiter).filter(Boolean),
    ...(platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
  ]);
  for (const dir of dirs) {
    const candidate = path.join(dir, trimmed);
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return true;
    }
  }
  return false;
});

const findManagedProtonPassCli = Effect.fn("OpenBot.findManagedProtonPassCli")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  directory: string,
  platform: NodeJS.Platform,
) {
  const binary = platform === "win32" ? "pass-cli.exe" : "pass-cli";
  const entries = yield* fs
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const candidate = path.join(directory, entry, binary);
    if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return candidate;
    }
  }
  return null;
});

const normalizeOrigin = (website: string): string => {
  const trimmed = website.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).origin;
  } catch {
    try {
      return new URL(`https://${trimmed}`).origin;
    } catch {
      return trimmed;
    }
  }
};

const loginAutofillPoliciesSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Literals(["exact", "anywhere", "never"])),
);
const decodeLoginAutofillPolicies = Schema.decodeUnknownSync(loginAutofillPoliciesSchema);
const encodeLoginAutofillPolicies = Schema.encodeSync(loginAutofillPoliciesSchema);

const localLoginAutofillOf = (login: unknown): "exact" | "anywhere" | "never" => {
  if (typeof login === "object" && login !== null && "autofill" in login) {
    const policy = (login as { readonly autofill?: unknown }).autofill;
    if (policy === "exact" || policy === "anywhere" || policy === "never") return policy;
  }
  return "anywhere";
};

const localLoginMatchesOrigin = (
  login: { readonly website: string; readonly autofill?: unknown },
  origin: string,
): boolean => {
  if (!origin) return false;
  const autofill = localLoginAutofillOf(login);
  if (autofill === "never") return false;
  const addresses = login.website
    .split(/[,\n]+/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return addresses.some((address) => websiteMatchesOrigin({ url: address, autofill }, origin));
};

const normalizeApiKeyName = (raw: string): string => {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "SECRET_KEY";
  return /^[A-Z]/.test(cleaned) ? cleaned : `KEY_${cleaned}`;
};

const maskSecret = (secret: string): string =>
  secret.length <= 8 || /[\r\n]/u.test(secret)
    ? "••••"
    : `${secret.slice(0, 4)}••••${secret.slice(-4)}`;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const isPasswordVaultError = Schema.is(PasswordVaultError);
const isOnePasswordOperationError = Schema.is(OnePasswordOperationError);
const isPasswordManagerError = Schema.is(PasswordManagerError);
const stated = (cause: unknown): string => {
  if (
    isPasswordVaultError(cause) ||
    isOnePasswordOperationError(cause) ||
    isPasswordManagerError(cause)
  ) {
    return cause.cause instanceof Error ? cause.cause.message : String(cause.cause);
  }
  return cause instanceof Error ? cause.message : String(cause);
};

type LinkPaymentWithSecretOutcome =
  | {
      readonly approved: true;
      readonly result: Extract<LinkPaymentResult, { readonly status: "approved" }>;
      readonly card: LinkCard;
    }
  | {
      readonly approved: false;
      readonly result: Exclude<LinkPaymentResult, { readonly status: "approved" }>;
    };

interface LinkAccountServiceHandle {
  readonly load: () => Effect.Effect<void>;
  readonly status: () => OpenBotLinkAccountStatus;
  readonly pendingVerificationUrl: () => string | null;
  readonly onChanged: (listener: (status: OpenBotLinkAccountStatus) => void) => () => void;
  readonly connected: () => boolean;
  readonly connect: () => Effect.Effect<OpenBotLinkAccountStatus>;
  readonly cancel: () => Effect.Effect<OpenBotLinkAccountStatus>;
  readonly disconnect: () => Effect.Effect<OpenBotLinkAccountStatus, LinkOperationError>;
  readonly dispose: () => Effect.Effect<void>;
  readonly requestPaymentWithSecret: (
    request: LinkPaymentRequest,
  ) => Effect.Effect<LinkPaymentWithSecretOutcome, LinkWalletError>;
  readonly requestPayment: (
    request: LinkPaymentRequest,
  ) => Effect.Effect<LinkPaymentResult, LinkWalletError>;
  readonly card: (cardId: string) => Effect.Effect<LinkCard | null, LinkWalletError>;
}

const makeLinkAccountStore = (options: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly filePath: string;
  readonly cipher: SecretCipher;
}) => {
  const { fs, path, random, filePath, cipher } = options;
  let record: LinkAccountRecord | null = null;
  const queue = Semaphore.makeUnsafe(1);

  const readEffect = Effect.fn("LinkAccountStore.read")(function* (): Effect.fn.Return<
    LinkAccountRecord | null,
    LinkOperationError
  > {
    const exists = yield* fs
      .exists(filePath)
      .pipe(Effect.mapError((cause) => new LinkOperationError({ cause })));
    if (!exists) return null;
    const source = yield* fs
      .readFileString(filePath)
      .pipe(Effect.mapError((cause) => new LinkOperationError({ cause })));
    if (source.length > LINK_ENVELOPE_MAX_BYTES) {
      return yield* new LinkOperationError({
        cause: new Error("The Link account file is too large."),
      });
    }
    return yield* linkDecode(() => {
      const envelope = linkEnvelopeSchema.parse(JSON.parse(source));
      return linkAccountRecordSchema.parse(
        JSON.parse(cipher.decrypt(Buffer.from(envelope.record, "base64"))),
      );
    }).pipe(
      Effect.mapError(
        () =>
          new LinkOperationError({ cause: new Error("The Link account file could not be read.") }),
      ),
    );
  });

  const load = Effect.fn("LinkAccountStore.load")(function* () {
    record = null;
    const result = yield* readEffect().pipe(Effect.result);
    if (Result.isFailure(result)) {
      const error = result.failure.cause;
      return error instanceof Error ? error : new Error("The Link account file could not be read.");
    }
    record = result.success;
    return null;
  });

  const write = Effect.fn("LinkAccountStore.write")(function* (
    next: LinkAccountRecord,
  ): Effect.fn.Return<void, LinkOperationError> {
    const encrypted = yield* linkDecode(() =>
      cipher.encrypt(JSON.stringify(next)).toString("base64"),
    );
    const dir = path.dirname(filePath);
    const suffix = (yield* random.uuidV4()).slice(0, 12);
    const tmpPath = `${filePath}.${suffix}.tmp`;
    yield* queue
      .withPermits(1)(
        Effect.gen(function* () {
          yield* fs
            .makeDirectory(dir, { recursive: true })
            .pipe(Effect.mapError((cause) => new LinkOperationError({ cause })));
          yield* fs
            .writeFileString(tmpPath, `${encodeJsonUnknown({ version: 1, record: encrypted })}\n`)
            .pipe(Effect.mapError((cause) => new LinkOperationError({ cause })));
          yield* fs.chmod(tmpPath, 0o600).pipe(Effect.ignore);
          yield* fs
            .rename(tmpPath, filePath)
            .pipe(Effect.mapError((cause) => new LinkOperationError({ cause })));
          record = next;
        }).pipe(Effect.ensuring(fs.remove(tmpPath, { force: true }).pipe(Effect.ignore))),
      )
      .pipe(Effect.uninterruptible);
  });

  const clear = Effect.fn("LinkAccountStore.clear")(function* (): Effect.fn.Return<
    void,
    LinkOperationError
  > {
    yield* queue
      .withPermits(1)(
        Effect.gen(function* () {
          yield* fs
            .remove(filePath, { force: true })
            .pipe(Effect.mapError((cause) => new LinkOperationError({ cause })));
          record = null;
        }),
      )
      .pipe(Effect.uninterruptible);
  });

  return {
    load,
    read: (): LinkAccountRecord | null => record,
    write,
    clear,
  };
};

const makeLinkAccountService = (options: {
  readonly store: ReturnType<typeof makeLinkAccountStore>;
  readonly openExternal: (url: string) => Promise<void>;
  readonly fetch: LinkFetch;
  readonly hostname: string;
  readonly now: () => number;
  readonly pollIntervalOverrideMs?: number;
  readonly approvalPollMs?: number;
  readonly approvalTimeoutMs?: number;
}): LinkAccountServiceHandle => {
  const { store, openExternal, fetch: fetchFn, hostname, now } = options;
  const approvalPollMs = options.approvalPollMs ?? LINK_APPROVAL_POLL_MS;
  const approvalTimeoutMs = options.approvalTimeoutMs ?? LINK_APPROVAL_TIMEOUT_MS;
  const serviceScope = Scope.makeUnsafe();
  const listeners = new Set<(status: OpenBotLinkAccountStatus) => void>();
  let pending: { readonly scope: Scope.Closeable; verificationUrl: string | null } | null = null;
  let expired = false;
  let errorText: string | null = null;
  let generation = 0;
  let disposed = false;
  const queue = Semaphore.makeUnsafe(1);
  const refreshQueue = Semaphore.makeUnsafe(1);

  const accessTokenExpired = (rec: LinkAccountRecord, margin = 0): boolean =>
    rec.accessTokenExpiresAt !== null && rec.accessTokenExpiresAt - margin <= now();

  const currentState = (): OpenBotLinkAccountStatus["state"] => {
    if (pending) return "pending";
    if (!store.read()) return "disconnected";
    return expired ? "expired" : "connected";
  };

  const status = (): OpenBotLinkAccountStatus => ({
    state: currentState(),
    email: store.read()?.email ?? null,
    error: errorText,
  });

  const emitStatus = (): void => {
    const next = status();
    for (const listener of listeners) listener(next);
  };

  const closePendingScope = (current: NonNullable<typeof pending>): Effect.Effect<void> =>
    Scope.close(current.scope, Exit.void).pipe(Effect.ignore);

  const failPending = Effect.fn("LinkAccount.failPending")(function* (
    current: NonNullable<typeof pending>,
    cause: unknown,
  ) {
    pending = null;
    errorText = redactText(cause instanceof Error ? cause.message : String(cause));
    yield* closePendingScope(current);
    emitStatus();
  });

  const serialize = <T>(
    change: () => Effect.Effect<T, LinkOperationError>,
  ): Effect.Effect<T, LinkOperationError> =>
    queue.withPermits(1)(Effect.suspend(change)).pipe(Effect.uninterruptible);

  const openPage = Effect.fn("LinkAccount.open")(function* (url: string) {
    yield* linkCall(() => openExternal(url)).pipe(Effect.ignore);
  });

  const send = Effect.fn("LinkAccount.send")(function* (
    method: "GET" | "POST",
    apiPath: string,
    body: Readonly<Record<string, string | number | boolean>> | undefined,
    accessToken: string,
  ): Effect.fn.Return<LinkHttpResponse, LinkOperationError> {
    const timeout = AbortSignal.timeout(LINK_REQUEST_TIMEOUT_MS);
    const response = yield* linkCall((signal) =>
      fetchFn(`${LINK_API_URL}${apiPath}`, {
        method,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${accessToken}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([signal, timeout]),
      }),
    ).pipe(
      Effect.mapError(({ cause }) => new LinkOperationError({ cause: linkUnreachable(cause) })),
    );
    const text = yield* linkCall(() => response.text()).pipe(Effect.orElseSucceed(() => ""));
    const data = yield* linkDecode((): unknown => JSON.parse(text)).pipe(
      Effect.orElseSucceed(() => null),
    );
    return { status: response.status, data };
  });

  const markExpired = Effect.fn("LinkAccount.markExpired")(function* (): Effect.fn.Return<
    never,
    LinkOperationError
  > {
    const message = "The Link connection expired. Connect Link again.";
    if (!expired) {
      expired = true;
      errorText = message;
      emitStatus();
    }
    return yield* new LinkOperationError({ cause: new Error(message) });
  });

  const refresh = Effect.fn("LinkAccount.refresh")(function* (
    stale: LinkAccountRecord,
  ): Effect.fn.Return<LinkAccountRecord, LinkOperationError> {
    const work = Effect.gen(function* () {
      const rec = store.read();
      if (!rec || expired) {
        return yield* new LinkOperationError({
          cause: new Error("Link is not connected. Connect it in Server settings > Vault > Cards."),
        });
      }
      if (rec.accessToken !== stale.accessToken) return rec;
      const refreshToken = rec.refreshToken;
      if (!refreshToken) {
        return yield* new LinkOperationError({
          cause: new Error("The Link connection expired. Connect Link again."),
        });
      }
      const currentGeneration = generation;
      const tokens = yield* refreshLinkToken({ fetch: fetchFn, now, refreshToken }).pipe(
        Effect.result,
      );
      if (Result.isFailure(tokens)) {
        const cause = tokens.failure.cause;
        if (isLinkAuthError(cause) && cause.failure === "refresh_rejected") {
          yield* serialize(() =>
            Effect.gen(function* () {
              if (currentGeneration !== generation) return;
              const currentNow = now();
              yield* store.write({
                ...rec,
                accessTokenExpiresAt: Math.min(rec.accessTokenExpiresAt ?? currentNow, currentNow),
                refreshToken: null,
              });
              expired = true;
              errorText = "The Link connection expired. Connect Link again.";
            }),
          );
          emitStatus();
        }
        return yield* tokens.failure;
      }
      registerTokenSecrets(tokens.success);
      const next: LinkAccountRecord = {
        ...rec,
        ...tokens.success,
        refreshToken: tokens.success.refreshToken ?? rec.refreshToken,
      };
      const committed = yield* serialize(() =>
        Effect.gen(function* () {
          if (currentGeneration !== generation) return false;
          yield* store.write(next);
          return true;
        }),
      );
      if (!committed) {
        return yield* new LinkOperationError({
          cause: new Error("Link is not connected. Connect it in Server settings > Vault > Cards."),
        });
      }
      return next;
    });
    return yield* refreshQueue.withPermits(1)(work).pipe(Effect.uninterruptible);
  });

  const api = Effect.fn("LinkAccount.api")(function* (
    method: "GET" | "POST",
    apiPath: string,
    body?: Readonly<Record<string, string | number | boolean>>,
  ): Effect.fn.Return<LinkHttpResponse, LinkOperationError> {
    let rec = store.read();
    if (!rec || expired) {
      return yield* new LinkOperationError({
        cause: new Error("Link is not connected. Connect it in Server settings > Vault > Cards."),
      });
    }
    if (!rec.refreshToken && accessTokenExpired(rec)) return yield* markExpired();
    if (accessTokenExpired(rec, LINK_REFRESH_MARGIN_MS) && rec.refreshToken) {
      rec = yield* refresh(rec);
    }
    const first = yield* send(method, apiPath, body, rec.accessToken);
    if (first.status === 401 && !rec.refreshToken) return yield* markExpired();
    if (first.status !== 401 || !rec.refreshToken) return first;
    rec = yield* refresh(rec);
    return yield* send(method, apiPath, body, rec.accessToken);
  });

  const readEmail = Effect.fn("LinkAccount.readEmail")(function* (accessToken: string) {
    const read = yield* send("GET", "/userinfo", undefined, accessToken).pipe(Effect.result);
    if (Result.isFailure(read) || read.success.status !== 200) return null;
    const parsed = linkUserInfoSchema.safeParse(read.success.data);
    return parsed.success ? (parsed.data.email ?? null) : null;
  });

  const readCard = Effect.fn("LinkAccount.readCard")(function* (id: string) {
    const read = yield* api("GET", `/spend_requests/${encodeURIComponent(id)}?include=card`);
    if (read.status === 404) return null;
    const spend = yield* parseLinkAnswer(linkSpendRequestWithCardSchema, read, "card");
    const card = spend.card;
    if (spend.status !== "approved" || !card) return null;
    registerCardNumberSecrets(card.number);
    return {
      secret: {
        number: card.number,
        securityCode: card.cvc ?? "",
        expMonth: card.exp_month,
        expYear: card.exp_year,
        nameOnCard: card.billing_address?.name ?? "",
      },
      brand: card.brand ?? null,
      validUntil: card.valid_until ?? null,
      merchantUrl: spend.merchant_url ?? "",
    };
  });

  const finishSignIn = Effect.fn("LinkAccount.finishSignIn")(function* (
    current: NonNullable<typeof pending>,
    device: LinkDeviceCode,
  ) {
    const signIn = Effect.gen(function* () {
      const tokens = yield* pollLinkDeviceToken({
        device,
        fetch: fetchFn,
        now,
        ...(options.pollIntervalOverrideMs !== undefined
          ? { slowDownMs: options.pollIntervalOverrideMs }
          : {}),
      });
      registerTokenSecrets(tokens);
      const email = yield* readEmail(tokens.accessToken);
      const rec: LinkAccountRecord = { ...tokens, email };
      const committed = yield* serialize(() =>
        Effect.gen(function* () {
          if (pending !== current || disposed) return false;
          yield* store.write(rec);
          generation += 1;
          pending = null;
          expired = false;
          errorText = null;
          return true;
        }),
      );
      if (committed) emitStatus();
    });
    yield* signIn.pipe(
      Effect.catch(({ cause }) =>
        Effect.gen(function* () {
          if (pending !== current) return;
          yield* failPending(current, cause);
        }),
      ),
    );
  });

  const load = Effect.fn("LinkAccount.load")(function* () {
    const err = yield* store.load();
    if (err) return;
    const rec = store.read();
    if (!rec) return;
    registerTokenSecrets(rec);
    expired = rec.refreshToken === null && accessTokenExpired(rec);
  });

  const connect = Effect.fn("LinkAccount.connect")(
    function* (): Effect.fn.Return<OpenBotLinkAccountStatus> {
      if (disposed) return status();
      const previous = pending;
      pending = null;
      if (previous) {
        yield* closePendingScope(previous);
      }
      const current = { scope: Scope.makeUnsafe(), verificationUrl: null as string | null };
      pending = current;
      errorText = null;
      emitStatus();
      const device = yield* requestLinkDeviceCode({
        fetch: fetchFn,
        hostname,
        now,
        ...(options.pollIntervalOverrideMs !== undefined
          ? { pollIntervalOverrideMs: options.pollIntervalOverrideMs }
          : {}),
      }).pipe(Effect.result);
      if (Result.isFailure(device)) {
        if (pending === current) {
          yield* failPending(current, device.failure.cause);
        }
        return status();
      }
      if (pending !== current) {
        yield* closePendingScope(current);
        return status();
      }
      current.verificationUrl = device.success.verificationUrl;
      yield* Effect.forkIn(openPage(device.success.verificationUrl), serviceScope);
      yield* Effect.forkIn(finishSignIn(current, device.success), current.scope);
      return status();
    },
  );

  const cancel = Effect.fn("LinkAccount.cancel")(
    function* (): Effect.fn.Return<OpenBotLinkAccountStatus> {
      const previous = pending;
      pending = null;
      errorText = null;
      if (previous) {
        yield* closePendingScope(previous);
      }
      emitStatus();
      return status();
    },
  );

  const disconnect = Effect.fn("LinkAccount.disconnect")(function* (): Effect.fn.Return<
    OpenBotLinkAccountStatus,
    LinkOperationError
  > {
    const previous = pending;
    pending = null;
    if (previous) {
      yield* closePendingScope(previous);
    }
    generation += 1;
    const rec = store.read();
    yield* serialize(() => store.clear());
    expired = false;
    errorText = null;
    emitStatus();
    const token = rec?.refreshToken ?? rec?.accessToken;
    if (token) {
      yield* Effect.forkIn(
        revokeLinkToken({ fetch: fetchFn, token }).pipe(Effect.ignore),
        serviceScope,
      );
    }
    return status();
  });

  const dispose = Effect.fn("LinkAccount.dispose")(function* () {
    disposed = true;
    const previous = pending;
    pending = null;
    if (previous) {
      yield* closePendingScope(previous);
    }
    listeners.clear();
    yield* Scope.close(serviceScope, Exit.void);
  });

  const requestPaymentWithSecret = Effect.fn("LinkAccount.requestPayment")(
    function* (
      request: LinkPaymentRequest,
    ): Effect.fn.Return<LinkPaymentWithSecretOutcome, LinkOperationError> {
      const methods = yield* api("GET", "/payment-details");
      const listed = yield* parseLinkAnswer(linkPaymentDetailsSchema, methods, "payment-details");
      const method =
        listed.payment_details.find((candidate) => candidate.is_default) ??
        listed.payment_details[0] ??
        null;
      if (!method) {
        return yield* new LinkOperationError({
          cause: new Error("The Link account has no card. Add a card in Link."),
        });
      }
      const created = yield* api("POST", "/spend_requests", {
        payment_details: method.id,
        credential_type: "card",
        amount: request.amount,
        ...(request.currency ? { currency: request.currency.toLowerCase() } : {}),
        context: request.context,
        merchant_name: request.merchantName,
        merchant_url: request.merchantUrl,
        request_approval: true,
      });
      let spend = yield* parseLinkAnswer(linkSpendRequestSchema, created, "spend request");
      let approvalUrl = spend.approval_url ?? null;
      if (!approvalUrl && LINK_WAITING_STATES.has(spend.status)) {
        const asked = yield* api(
          "POST",
          `/spend_requests/${encodeURIComponent(spend.id)}/request_approval`,
        );
        approvalUrl = (yield* parseLinkAnswer(linkApprovalLinkSchema, asked, "approval"))
          .approval_link;
      }
      if (approvalUrl && isLinkPage(approvalUrl)) {
        yield* Effect.forkIn(openPage(approvalUrl), serviceScope);
      }
      const deadline = now() + approvalTimeoutMs;
      while (LINK_WAITING_STATES.has(spend.status)) {
        if (now() >= deadline) {
          return {
            approved: false,
            result: {
              status: "expired",
              detail: "The user did not answer in Link within 5 minutes.",
            },
          };
        }
        if (approvalPollMs > 0) {
          yield* Effect.sleep(Duration.millis(approvalPollMs));
        } else {
          yield* Effect.yieldNow;
        }
        const read = yield* api("GET", `/spend_requests/${encodeURIComponent(spend.id)}`).pipe(
          Effect.result,
        );
        if (Result.isFailure(read)) {
          if (isLinkUnreachable(read.failure)) continue;
          return yield* read.failure;
        }
        if (read.success.status >= 500) continue;
        spend = yield* parseLinkAnswer(linkSpendRequestSchema, read.success, "spend request");
      }
      if (spend.status !== "approved") {
        const terminalStatus: "denied" | "expired" | "requires_action" | "failed" =
          spend.status === "denied" ||
          spend.status === "expired" ||
          spend.status === "requires_action"
            ? spend.status
            : "failed";
        return {
          approved: false,
          result: {
            status: terminalStatus,
            detail: terminalStatus === "failed" ? `Link answered ${spend.status}.` : null,
          },
        };
      }
      const cardId = `${LINK_CARD_ID_PREFIX}${spend.id}`;
      const loaded = yield* readCard(spend.id);
      if (!loaded) {
        return yield* new LinkOperationError({ cause: linkUnexpected("card") });
      }
      return {
        approved: true,
        result: {
          status: "approved",
          cardId,
          brand: loaded.brand,
          last4: loaded.secret.number.slice(-4),
          expMonth: loaded.secret.expMonth,
          expYear: loaded.secret.expYear,
          validUntil: loaded.validUntil,
        },
        card: {
          secret: loaded.secret,
          merchantUrl: loaded.merchantUrl || request.merchantUrl,
          brand: loaded.brand,
          validUntil: loaded.validUntil,
        },
      };
    },
    (operation) => operation.pipe(Effect.mapError(toLinkWalletError)),
  );

  const requestPayment = Effect.fn("LinkAccount.requestPaymentResult")(function* (
    request: LinkPaymentRequest,
  ): Effect.fn.Return<LinkPaymentResult, LinkWalletError> {
    const outcome = yield* requestPaymentWithSecret(request);
    return outcome.result;
  });

  const card = Effect.fn("LinkAccount.card")(
    function* (cardId: string): Effect.fn.Return<LinkCard | null, LinkOperationError> {
      if (!cardId.startsWith(LINK_CARD_ID_PREFIX)) return null;
      const loaded = yield* readCard(cardId.slice(LINK_CARD_ID_PREFIX.length));
      return loaded
        ? {
            secret: loaded.secret,
            merchantUrl: loaded.merchantUrl,
            brand: loaded.brand,
            validUntil: loaded.validUntil,
          }
        : null;
    },
    (operation) => operation.pipe(Effect.mapError(toLinkWalletError)),
  );

  return {
    load,
    status,
    pendingVerificationUrl: () => pending?.verificationUrl ?? null,
    onChanged: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connected: () => store.read() !== null && !expired,
    connect,
    cancel,
    disconnect,
    dispose,
    requestPaymentWithSecret,
    requestPayment,
    card,
  };
};

export interface BotVaultCliCommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface BotVaultOptions {
  readonly onAudit?: (entry: AppendAuditInput) => Effect.Effect<void>;
  readonly onSecretApprovalCreated?: (request: OpenBotVaultSecretRequest) => Effect.Effect<void>;
  readonly onSecretApprovalResolved?: (
    request: OpenBotVaultSecretRequest,
    approved: boolean,
  ) => Effect.Effect<void>;
  readonly protonPassRunCli?: ProtonPassCliRunner;
  readonly protonPassInstallCli?: (options: {
    readonly directory: string;
    readonly target: RuntimeTarget;
    readonly signal: AbortSignal;
  }) => Effect.Effect<string, PasswordManagerError>;
  readonly runBitwardenCli?: (
    executable: string,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
  ) => Effect.Effect<BotVaultCliCommandResult>;
  readonly onePasswordFindCli?: () => Effect.Effect<string[]>;
  readonly onePasswordRunCli?: OnePasswordCliRunner;
  readonly onePasswordCreateClient?: (token: string) => Promise<OnePasswordClient>;
  readonly onePasswordOpenExternal?: (url: string) => Promise<void>;
  readonly linkFetch?: LinkFetch;
  readonly linkOpenExternal?: (url: string) => Promise<void>;
  readonly linkPollIntervalMs?: number;
  readonly linkApprovalPollMs?: number;
  readonly linkApprovalTimeoutMs?: number;
  readonly localVaultDir?: string;
  readonly separateLocalVault?: boolean;
  readonly remoteHost?: BotVaultRemoteHostBridge;
  readonly now?: () => number;
}

export const makeBotVault = Effect.fn("OpenBot.vault")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotVaultOptions,
) {
  const audit = (entry: AppendAuditInput) =>
    options?.onAudit ? options.onAudit(entry).pipe(Effect.ignore) : Effect.void;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const hostname = yield* HostProcess.Hostname;
  const env = yield* HostProcess.Environment;
  const random = yield* SecureRandom.SecureRandom;
  const fetchImpl = yield* FetchHttpClient.Fetch;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const spawnerOpt = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-vault-key", 32);
  const cipher = routineCipher(key);
  const target = runtimeTargetFor(platform, arch);

  const openExternal = async (url: string): Promise<void> => {
    const parsed = URL.parse(url);
    if (!parsed || !EXTERNAL_URL_PROTOCOLS.has(parsed.protocol)) {
      throw new Error("Blocked external URL with unsupported protocol.");
    }
    if (Option.isNone(spawnerOpt)) return;
    const command =
      platform === "darwin"
        ? ChildProcess.make("open", [parsed.href])
        : platform === "win32"
          ? ChildProcess.make("cmd", ["/c", "start", "", parsed.href])
          : ChildProcess.make("xdg-open", [parsed.href]);
    await runPromise(
      Effect.scoped(
        spawnerOpt.value.spawn(command).pipe(
          Effect.flatMap((handle) => handle.exitCode),
          Effect.asVoid,
        ),
      ).pipe(Effect.ignore),
    );
  };

  const nowMs = (): number =>
    options?.now ? options.now() : DateTime.toEpochMillis(DateTime.nowUnsafe());

  const store = new VaultStore(path.join(stateDir, "openbot-vault.json"), cipher);
  const service = new VaultService({ store, canPersist: () => true });
  yield* service.load();

  const hasSeparateLocalVault =
    options?.separateLocalVault === true || options?.localVaultDir !== undefined;
  const localService = hasSeparateLocalVault
    ? new VaultService({
        store: new VaultStore(
          path.join(options?.localVaultDir ?? stateDir, "openbot-local-vault.json"),
          cipher,
        ),
        canPersist: () => true,
      })
    : service;
  if (hasSeparateLocalVault) {
    yield* localService.load();
  }

  const linkAccountStore = makeLinkAccountStore({
    fs,
    path,
    random,
    filePath: path.join(stateDir, "openbot-link-account-v1.json"),
    cipher,
  });
  const linkAccount = yield* Effect.acquireRelease(
    Effect.sync(() =>
      makeLinkAccountService({
        store: linkAccountStore,
        openExternal: options?.linkOpenExternal ?? openExternal,
        fetch: options?.linkFetch ?? ((url, init) => fetchImpl(url, init)),
        hostname,
        now: nowMs,
        ...(options?.linkPollIntervalMs !== undefined
          ? { pollIntervalOverrideMs: options.linkPollIntervalMs }
          : {}),
        ...(options?.linkApprovalPollMs !== undefined
          ? { approvalPollMs: options.linkApprovalPollMs }
          : {}),
        ...(options?.linkApprovalTimeoutMs !== undefined
          ? { approvalTimeoutMs: options.linkApprovalTimeoutMs }
          : {}),
      }),
    ),
    (connector) => connector.dispose().pipe(Effect.ignore),
  );
  yield* linkAccount.load();

  const bitwardenDataDir = path.join(stateDir, "openbot-bitwarden-cli");
  const bitwardenCliDir = path.join(stateDir, "openbot-tools", "bitwarden");

  const bitwardenCliStartsHere = Effect.fn("OpenBot.bitwardenCliStartsHere")(function* (
    cliPath: string,
    dataDirectory: string,
  ) {
    if (Option.isNone(spawnerOpt)) return false;
    if (!(yield* fs.exists(cliPath).pipe(Effect.orElseSucceed(() => false)))) return false;
    return yield* spawnerOpt.value
      .string(
        ChildProcess.make(cliPath, ["--version"], {
          env: {
            ...env,
            BITWARDENCLI_INTERACTIVE: "false",
            BITWARDENCLI_APPDATA_DIR: dataDirectory,
          },
        }),
      )
      .pipe(
        Effect.timeoutOption(Duration.seconds(15)),
        Effect.map(
          (output) => Option.isSome(output) && output.value.trim() === BITWARDEN_CLI_VERSION,
        ),
        Effect.orElseSucceed(() => false),
      );
  });

  const managedBitwardenCli = Effect.fn("OpenBot.managedBitwardenCli")(function* (
    installTarget: RuntimeTarget,
    signal: AbortSignal,
  ): Effect.fn.Return<string, PasswordVaultError> {
    const executable = bitwardenExecutableName(installTarget);
    const destination = path.join(bitwardenCliDir, BITWARDEN_CLI_VERSION);
    const cliPath = path.join(destination, executable);
    if (yield* bitwardenCliStartsHere(cliPath, bitwardenDataDir)) return cliPath;

    const failInstall = (cause: unknown) =>
      new PasswordVaultError({
        cause: cause instanceof Error ? cause : new Error(String(cause)),
      });
    const failedMessage = "Could not install Bitwarden CLI automatically.";
    const token = yield* random.uuidV4();
    const staging = path.join(bitwardenCliDir, `.staging-${token.slice(0, 12)}`);
    const archive = `${staging}.zip`;

    yield* fs
      .makeDirectory(bitwardenCliDir, { recursive: true })
      .pipe(Effect.mapError(failInstall));

    return yield* Effect.gen(function* () {
      const digest = yield* Effect.tryPromise({
        try: (interrupted) =>
          downloadArchive({
            url: bitwardenArchiveUrl(installTarget),
            archive,
            failed: failedMessage,
            signal: AbortSignal.any([signal, interrupted]),
            fetch: (input, init) => fetchImpl(input, init),
          }),
        catch: failInstall,
      });
      if (digest !== BITWARDEN_CLI_ARCHIVES[installTarget].sha256) {
        return yield* failInstall(new Error(failedMessage));
      }

      const archiveBytes = yield* fs.readFile(archive).pipe(Effect.mapError(failInstall));
      const extracted = yield* Effect.try({
        try: () => unzipSync(archiveBytes),
        catch: failInstall,
      });
      const binaryEntry = Object.entries(extracted).find(
        ([entryName]) => entryName === executable || entryName.endsWith(`/${executable}`),
      );
      if (!binaryEntry) {
        return yield* failInstall(new Error(failedMessage));
      }

      const stagedBinary = path.join(staging, executable);
      yield* fs.makeDirectory(staging, { recursive: true }).pipe(Effect.mapError(failInstall));
      yield* fs.writeFile(stagedBinary, binaryEntry[1]).pipe(Effect.mapError(failInstall));
      yield* fs.chmod(stagedBinary, 0o755).pipe(Effect.mapError(failInstall));
      yield* fs
        .remove(destination, { recursive: true, force: true })
        .pipe(Effect.mapError(failInstall));
      yield* fs.rename(staging, destination).pipe(Effect.mapError(failInstall));

      if (!(yield* bitwardenCliStartsHere(cliPath, bitwardenDataDir))) {
        return yield* failInstall(new Error("Installed Bitwarden CLI could not start."));
      }
      return cliPath;
    }).pipe(
      Effect.ensuring(
        fs
          .remove(archive, { force: true })
          .pipe(
            Effect.andThen(fs.remove(staging, { recursive: true, force: true })),
            Effect.ignore,
          ),
      ),
    );
  });

  const bitwardenStore = new BitwardenConnectorStore(
    path.join(stateDir, "openbot-bitwarden.json"),
    cipher,
  );
  const customBitwardenRunCli = options?.runBitwardenCli
    ? async (
        executable: string,
        args: string[],
        runEnv: Record<string, string>,
        _signal: AbortSignal,
      ): Promise<string> => {
        const res = await runPromise(options.runBitwardenCli!(executable, args, runEnv));
        if (res.code !== 0) {
          throw new Error(
            res.stderr.trim() || res.stdout.trim() || "Bitwarden CLI command failed.",
          );
        }
        return res.stdout;
      }
    : undefined;
  const customBitwardenFindCli = options?.runBitwardenCli
    ? () => Effect.succeed({ executable: target ? bitwardenExecutableName(target) : "bw" })
    : undefined;
  const bitwarden = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new BitwardenConnectorService({
          ...(customBitwardenRunCli ? { runCli: customBitwardenRunCli } : {}),
          ...(customBitwardenFindCli ? { findCli: customBitwardenFindCli } : {}),
          host: {
            store: bitwardenStore,
            dataDirectory: bitwardenDataDir,
            installCli: target ? (signal) => managedBitwardenCli(target, signal) : null,
          },
        }),
    ),
    (connector) => connector.dispose().pipe(Effect.ignore),
  );
  yield* bitwarden.load();

  const onePasswordCliDir = path.join(stateDir, "openbot-tools", "1password");
  let onePasswordDesktopError: string | null = null;
  const onePasswordStore = new OnePasswordConnectorStore(
    path.join(stateDir, "openbot-1password.json"),
    cipher,
  );
  const onePassword = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new OnePasswordConnectorService({
          store: onePasswordStore,
          hostName: hostname,
          appVersion: "1.0.0",
          cliInstall: target ? { directory: onePasswordCliDir, target } : null,
          installCli: target
            ? (signal) => installOnePasswordCli({ directory: onePasswordCliDir, target, signal })
            : undefined,
          openExternal: options?.onePasswordOpenExternal ?? openExternal,
          ...(options?.onePasswordFindCli ? { findCli: options.onePasswordFindCli } : {}),
          ...(options?.onePasswordRunCli ? { runCli: options.onePasswordRunCli } : {}),
          ...(options?.onePasswordCreateClient
            ? { createClient: options.onePasswordCreateClient }
            : {}),
        }),
    ),
    (connector) => connector.dispose().pipe(Effect.ignore),
  );
  yield* onePassword.load();
  const opManagedPreinstalled =
    target !== null && (yield* installedManagedCli(onePasswordCliDir, target)) !== null;

  const protonPassCliDir = path.join(stateDir, "openbot-tools", "protonpass");
  const protonPassConfigPath = path.join(stateDir, "openbot-protonpass-config.json");
  let protonPassInstallingCli = false;
  let protonPassCustomCliPath: string | null = null;
  let protonPassVaultOverride: string | null = null;
  let protonPassLocalError: string | null = null;

  if (yield* fs.exists(protonPassConfigPath).pipe(Effect.orElseSucceed(() => false))) {
    const rawPpCfg = yield* fs
      .readFileString(protonPassConfigPath)
      .pipe(Effect.orElseSucceed(() => ""));
    if (rawPpCfg) {
      const restored = yield* Effect.try({
        try: () => {
          const envelope = parseJsonUnknown(rawPpCfg) as {
            version?: number;
            record?: string;
          };
          if (envelope.version !== 1 || typeof envelope.record !== "string") return null;
          const plain = cipher.decrypt(Buffer.from(envelope.record, "base64"));
          const parsed = parseJsonUnknown(plain) as {
            vaultName?: unknown;
            cliPath?: unknown;
          };
          return {
            vaultName:
              typeof parsed.vaultName === "string" && parsed.vaultName.trim()
                ? parsed.vaultName.trim()
                : null,
            cliPath:
              typeof parsed.cliPath === "string" && parsed.cliPath.trim()
                ? parsed.cliPath.trim()
                : null,
          };
        },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (restored) {
        protonPassVaultOverride = restored.vaultName;
        protonPassCustomCliPath = restored.cliPath;
      }
    }
  }

  const persistProtonPassConfig = Effect.fn("OpenBot.persistProtonPassConfig")(function* () {
    if (protonPassVaultOverride === null && protonPassCustomCliPath === null) {
      yield* fs.remove(protonPassConfigPath, { force: true }).pipe(Effect.ignore);
      return;
    }
    const encrypted = cipher
      .encrypt(
        encodeJsonUnknown({
          vaultName: protonPassVaultOverride,
          cliPath: protonPassCustomCliPath,
        }),
      )
      .toString("base64");
    yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
    yield* fs
      .writeFileString(protonPassConfigPath, encodeJsonUnknown({ version: 1, record: encrypted }))
      .pipe(Effect.ignore);
  });

  const defaultPassBinary = platform === "win32" ? "pass-cli.exe" : "pass-cli";
  let protonPassCliAvailable = protonPassCustomCliPath
    ? yield* executableOnPath(fs, path, protonPassCustomCliPath, env, platform)
    : (yield* findManagedProtonPassCli(fs, path, protonPassCliDir, platform)) !== null ||
      (yield* executableOnPath(fs, path, defaultPassBinary, env, platform));

  const protonPassTargets = protonPassTargetsFor(platform, arch);
  const runProtonPassInstaller =
    options?.protonPassInstallCli ??
    ((installOpts: {
      readonly directory: string;
      readonly target: RuntimeTarget;
      readonly signal: AbortSignal;
    }) => managedProtonPassCli(installOpts));

  const installProtonPassManaged = (
    signal: AbortSignal,
  ): Effect.Effect<string, PasswordManagerError> => {
    if (protonPassTargets.length === 0) {
      const message = protonPassManualInstallInstructions(platform, arch);
      protonPassLocalError = message;
      changed();
      return Effect.fail(passwordManagerFailure(message));
    }
    return Effect.gen(function* () {
      protonPassInstallingCli = true;
      protonPassLocalError = null;
      changed();
      let lastError: PasswordManagerError | null = null;
      for (const candidateTarget of protonPassTargets) {
        if (signal.aborted) {
          return yield* passwordManagerFailure("Proton Pass CLI install was cancelled.");
        }
        const attempt = yield* runProtonPassInstaller({
          directory: protonPassCliDir,
          target: candidateTarget,
          signal,
        }).pipe(Effect.result);
        if (Result.isSuccess(attempt)) {
          protonPassCliAvailable = true;
          return attempt.success;
        }
        lastError = attempt.failure;
      }
      const message = `${stated(lastError ?? new Error("Proton Pass CLI install failed."))} ${protonPassManualInstallInstructions(platform, arch)}`;
      if (!signal.aborted) {
        protonPassLocalError = message;
      }
      return yield* passwordManagerFailure(message);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          protonPassInstallingCli = false;
          changed();
        }),
      ),
    );
  };

  const baseProtonPassRunCli: ProtonPassCliRunner =
    options?.protonPassRunCli ?? runProtonPassCliStream(env);
  const protonPassRunCli: ProtonPassCliRunner = (executable, args, runOpts) => {
    const resolvedExec = protonPassCustomCliPath ?? executable;
    const nextEnv = protonPassVaultOverride
      ? { ...runOpts.env, PROTON_PASS_VAULT_NAME: protonPassVaultOverride }
      : runOpts.env;
    return baseProtonPassRunCli(resolvedExec, args, { ...runOpts, env: nextEnv });
  };

  const protonPassStore = new EncryptedRecordStore<ProtonPassRecord>({
    path: path.join(stateDir, "openbot-protonpass.json"),
    cipher,
    decode: decodeProtonPassRecord,
    unreadable: "The Proton Pass connection file could not be read.",
  });
  const protonPass = new ProtonPassDriver({
    store: protonPassStore,
    dataDirectory: path.join(stateDir, "openbot-protonpass-host"),
    hostName: hostname,
    installCli: (signal) =>
      protonPassCustomCliPath
        ? Effect.succeed(protonPassCustomCliPath)
        : installProtonPassManaged(signal),
    ...(protonPassRunCli ? { runCli: protonPassRunCli } : {}),
  });
  const passwordManagers = yield* Effect.acquireRelease(
    Effect.sync(() => new PasswordManagersService([protonPass])),
    (managerService) => managerService.dispose().pipe(Effect.ignore),
  );
  yield* passwordManagers.load();

  const pendingRequests = new Map<string, PendingSecretEntry>();
  const linkPaymentCards = new Map<string, EphemeralLinkCard>();
  const vaultSecretsDir = path.join(stateDir, "vault-secrets");

  const pruneExpiredLinkCards = (): void => {
    const now = nowMs();
    for (const [id, entry] of linkPaymentCards) {
      if (entry.expiresAtMs <= now) {
        linkPaymentCards.delete(id);
      }
    }
  };

  const registerLinkPaymentCard = (input: RegisterLinkPaymentCardInput): void => {
    pruneExpiredLinkCards();
    const now = nowMs();
    const ttlMs = Math.max(1_000, Math.min(60 * 60_000, input.ttlMs ?? LINK_CARD_TTL_MS));
    const merchantOrigin = normalizeOrigin(input.merchantUrl);
    if (input.secret) {
      registerCardNumberSecrets(input.secret.number);
    }
    linkPaymentCards.set(input.cardId, {
      cardId: input.cardId,
      agentId: input.agentId,
      merchantName: input.merchantName,
      merchantUrl: input.merchantUrl,
      merchantOrigin,
      amount: input.amount,
      currency: input.currency,
      createdAtMs: now,
      expiresAtMs: now + ttlMs,
      ...(input.secret !== undefined ? { secret: input.secret } : {}),
      approvedFrames: new Map(),
    });
  };

  const requestLinkPayment = Effect.fn("OpenBot.requestLinkPayment")(function* (
    input: RequestLinkPaymentInput,
  ): Effect.fn.Return<LinkPaymentResult, OpenBotChannelError> {
    if (!linkAccount.connected()) {
      return yield* refused(
        "Link is not connected. Ask the user to connect Link in Settings → Secrets & Vault, or use a saved card.",
      );
    }
    const outcome = yield* linkAccount
      .requestPaymentWithSecret({
        amount: input.amount,
        ...(input.currency ? { currency: input.currency } : {}),
        merchantName: input.merchantName,
        merchantUrl: input.merchantUrl,
        context: input.context,
      })
      .pipe(Effect.mapError((error) => refused(error.message)));
    const currency = (input.currency ?? "USD").toUpperCase();
    if (!outcome.approved) {
      yield* audit({
        actor: `agent:${input.agentId}`,
        action: "vault.link-payment",
        target: normalizeOrigin(input.merchantUrl) || input.merchantName,
        summary: `Link payment for ${input.merchantName} ended with status "${outcome.result.status}"`,
        outcome: outcome.result.status === "denied" ? "denied" : "failed",
      });
      return outcome.result;
    }
    const parsedValidUntil = outcome.result.validUntil
      ? Date.parse(outcome.result.validUntil)
      : NaN;
    const ttlMs =
      Number.isFinite(parsedValidUntil) && parsedValidUntil > nowMs()
        ? parsedValidUntil - nowMs()
        : LINK_CARD_TTL_MS;
    registerLinkPaymentCard({
      cardId: outcome.result.cardId,
      agentId: input.agentId,
      merchantName: input.merchantName,
      merchantUrl: outcome.card.merchantUrl || input.merchantUrl,
      amount: input.amount,
      currency,
      ttlMs,
      secret: {
        number: outcome.card.secret.number,
        nameOnCard: outcome.card.secret.nameOnCard,
        expMonth: outcome.card.secret.expMonth,
        expYear: outcome.card.secret.expYear,
        securityCode: outcome.card.secret.securityCode,
        brand: normalizeLinkCardBrand(outcome.result.brand),
        last4: outcome.result.last4,
      },
    });
    yield* audit({
      actor: `agent:${input.agentId}`,
      action: "vault.link-payment",
      target: outcome.result.cardId,
      summary: `Approved Link virtual card •••• ${outcome.result.last4} for ${input.merchantName}`,
      outcome: "succeeded",
    });
    return outcome.result;
  });

  const getLinkPaymentCard = (cardId: string, agentId: string): EphemeralLinkCard | null => {
    pruneExpiredLinkCards();
    const entry = linkPaymentCards.get(cardId);
    if (!entry || entry.agentId !== agentId) return null;
    return entry;
  };

  const cleanupExpiredSecrets = Effect.fn("OpenBot.cleanupExpiredVaultSecrets")(function* (
    maxAgeMs = VAULT_SECRET_TTL_MS,
  ) {
    const entries = yield* fs
      .readDirectory(vaultSecretsDir)
      .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
    if (entries.length === 0) return { removed: 0 };
    const cutoff = nowMs() - Math.max(0, maxAgeMs);
    let removed = 0;
    for (const entry of entries) {
      const fullPath = path.join(vaultSecretsDir, entry);
      const info = yield* fs.stat(fullPath).pipe(Effect.orElseSucceed(() => null));
      if (!info || info.type !== "File") continue;
      const modifiedMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : 0;
      if (modifiedMs <= cutoff) {
        yield* fs.remove(fullPath, { force: true }).pipe(Effect.ignore);
        removed += 1;
      }
    }
    return { removed };
  });

  yield* cleanupExpiredSecrets().pipe(Effect.ignore);
  yield* cleanupExpiredSecrets().pipe(
    Effect.ignore,
    Effect.repeat(Schedule.spaced(VAULT_SECRET_CLEANUP_INTERVAL)),
    Effect.forkScoped,
  );

  const stopVault = service.onChanged(() => changed());
  const stopLocalVault = hasSeparateLocalVault ? localService.onChanged(() => changed()) : null;
  const stopBitwarden = bitwarden.onChanged(() => changed());
  const stopOnePassword = onePassword.onChanged(() => changed());
  const stopPasswordManagers = passwordManagers.onChanged(() => changed());
  const stopLinkAccount = linkAccount.onChanged(() => changed());
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      stopVault();
      stopLocalVault?.();
      stopBitwarden();
      stopOnePassword();
      stopPasswordManagers();
      stopLinkAccount();
      for (const entry of pendingRequests.values()) {
        yield* Deferred.fail(entry.deferred, refused("Vault is shutting down.")).pipe(
          Effect.ignore,
        );
      }
      pendingRequests.clear();
      linkPaymentCards.clear();
      yield* fs.remove(vaultSecretsDir, { recursive: true, force: true }).pipe(Effect.ignore);
    }),
  );

  const refreshProtonPassCliStatus = Effect.fn("OpenBot.refreshProtonPassCliStatus")(function* () {
    if (protonPassCustomCliPath) {
      protonPassCliAvailable = yield* executableOnPath(
        fs,
        path,
        protonPassCustomCliPath,
        env,
        platform,
      );
      protonPassLocalError = protonPassCliAvailable
        ? null
        : `Proton Pass CLI (${protonPassCustomCliPath}) is not installed or not in PATH.`;
      changed();
      return;
    }
    const managed = yield* findManagedProtonPassCli(fs, path, protonPassCliDir, platform);
    protonPassCliAvailable =
      managed !== null || (yield* executableOnPath(fs, path, defaultPassBinary, env, platform));
    protonPassLocalError = protonPassCliAvailable
      ? null
      : `Proton Pass CLI (${defaultPassBinary}) is not installed or not in PATH.`;
    changed();
  });

  const onePasswordStatus = (): OpenBotOnePasswordStatus => {
    const status = onePassword.status();
    const connected = status.state === "connected";
    const cliAvailable =
      status.setup.cli === "ready" || (status.setup.cli === "checking" && opManagedPreinstalled);
    const accountLabel = connected
      ? status.vaultNames.length > 0
        ? status.vaultNames.join(", ")
        : "1Password"
      : null;
    return {
      connected,
      connecting: status.state === "connecting",
      state: status.state,
      accounts: status.accounts.map((account) => ({ id: account.id, label: account.label })),
      appIntegration: status.setup.appIntegration,
      cliAvailable,
      installingCli: status.setup.cli === "installing",
      canInstallCli: status.setup.canInstall,
      cliVersion: status.setup.cliVersion,
      vaultNames: [...status.vaultNames],
      loginCount: status.loginCount,
      accountLabel,
      error: onePasswordDesktopError ?? status.error,
    };
  };

  const protonPassStatus = (): OpenBotProtonPassStatus => {
    const pmStatus = protonPass.status();
    const connected = pmStatus.state === "connected";
    const vaultNames = [...pmStatus.vaultNames];
    return {
      connected,
      signingIn: pmStatus.state === "signing-in",
      step: pmStatus.step,
      errorCode: pmStatus.errorCode,
      expiresAt: pmStatus.expiresAt,
      methods: [...pmStatus.methods],
      cliAvailable: protonPassCliAvailable || connected,
      installingCli: protonPassInstallingCli,
      canInstallCli: protonPassTargets.length > 0,
      signInUrl: pmStatus.signInUrl,
      vaultNames,
      loginCount: pmStatus.loginCount,
      account: connected ? (vaultNames[0] ?? "Proton Pass") : null,
      vaultName: protonPassVaultOverride ?? vaultNames[0] ?? null,
      error: pmStatus.error ?? protonPassLocalError,
    };
  };

  const passwordManagerRoutes = passwordManagers.routes();
  const routerSources = [
    { prefix: "vault:", name: "OpenBot Vault", vault: service.logins },
    { prefix: "bitwarden:", name: "Bitwarden", vault: bitwarden },
    { prefix: "1password:", name: "1Password", vault: onePassword },
    ...passwordManagerRoutes,
  ] as const;
  const routerPrefixes = routerSources.map((source) => source.prefix);
  const logins = passwordVaultRouter(routerSources);

  const bitwardenStatus = () => bitwarden.status();

  const snapshot = (): OpenBotVaultSnapshot => {
    const state = service.state();
    const opStatus = onePasswordStatus();
    return {
      status: state.status,
      items: state.items,
      agentScope: state.agentScope ?? true,
      bitwarden: bitwardenStatus(),
      onePassword: opStatus,
      onePasswordInstallHint: opStatus.cliAvailable
        ? null
        : onePasswordInstallHintForPlatform(platform),
      protonPass: protonPassStatus(),
      linkAccount: linkAccount.status(),
      pendingSecretRequests: Array.from(pendingRequests.values(), (entry) => entry.request),
    };
  };

  const localSnapshot = (): OpenBotVaultSnapshot => {
    const state = localService.state();
    const opStatus = onePasswordStatus();
    return {
      status: state.status,
      items: state.items,
      agentScope: hasSeparateLocalVault ? false : (state.agentScope ?? true),
      bitwarden: bitwardenStatus(),
      onePassword: opStatus,
      onePasswordInstallHint: opStatus.cliAvailable
        ? null
        : onePasswordInstallHintForPlatform(platform),
      protonPass: protonPassStatus(),
      linkAccount: linkAccount.status(),
      pendingSecretRequests: Array.from(pendingRequests.values(), (entry) => entry.request),
    };
  };

  const requestSecretApproval = Effect.fn("OpenBot.requestSecretApproval")(function* (
    input: RequestSecretApprovalInput,
  ): Effect.fn.Return<SecretApprovalDecision, OpenBotChannelError> {
    const id = yield* random.uuidV4();
    const now = yield* DateTime.now;
    const request: OpenBotVaultSecretRequest = {
      id,
      kind: input.kind,
      agentId: input.agentId,
      website: input.website ?? null,
      itemId: input.itemId ?? null,
      label: input.label,
      reason: input.reason,
      fields: [...(input.fields ?? [])],
      createdAt: DateTime.formatIso(now),
      status: "pending",
    };
    const deferred = yield* Deferred.make<SecretApprovalDecision, OpenBotChannelError>();
    pendingRequests.set(id, { request, deferred });
    changed();
    if (options?.onSecretApprovalCreated) {
      yield* options.onSecretApprovalCreated(request).pipe(Effect.ignore);
    }

    const timeoutMs = input.timeoutMs ?? DEFAULT_SECRET_APPROVAL_TIMEOUT_MS;
    return yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.flatMap((result) =>
        Effect.fromOption(result).pipe(
          Effect.mapError(() => refused("Secret approval request timed out.")),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (pendingRequests.delete(id)) {
            changed();
          }
        }),
      ),
    );
  });

  const loginPoliciesFile = path.join(stateDir, "openbot-vault-login-policies.json");
  let loginAutofillPolicies: Record<string, "exact" | "anywhere" | "never"> = {};
  const existingLoginPoliciesText = yield* fs
    .readFileString(loginPoliciesFile)
    .pipe(Effect.orElseSucceed(() => null));
  if (existingLoginPoliciesText !== null) {
    const decoded = yield* Effect.try({
      try: () => decodeLoginAutofillPolicies(existingLoginPoliciesText),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (decoded !== null) {
      loginAutofillPolicies = { ...decoded };
    }
  }
  const persistLoginAutofillPolicies = Effect.fn("OpenBot.vaultPersistLoginPolicies")(function* () {
    yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
    yield* fs
      .writeFileString(loginPoliciesFile, encodeLoginAutofillPolicies(loginAutofillPolicies))
      .pipe(Effect.ignore);
  });

  const localLoginAutofillById = (loginId: string): "exact" | "anywhere" | "never" => {
    const storedPolicy = loginAutofillPolicies[loginId];
    if (storedPolicy !== undefined) return storedPolicy;
    const item = service
      .state()
      .items.find((candidate) => candidate.kind === "login" && candidate.id === loginId);
    return localLoginAutofillOf(item);
  };

  const resolveLoginById = Effect.fn("OpenBot.resolveLoginById")(function* (
    loginId: string,
    website: string,
    agentId: string,
  ): Effect.fn.Return<ZeroExposureLoginResolution, OpenBotChannelError> {
    const isPrefixed = routerPrefixes.some((prefix) => loginId.startsWith(prefix));
    if (isPrefixed) {
      const origin = normalizeOrigin(website);
      const candidates = yield* logins
        .loginsFor(origin, agentId)
        .pipe(Effect.mapError((cause) => refused(stated(cause))));
      const matched = candidates?.find((entry) => entry.id === loginId);
      const password = yield* logins
        .secretFor(loginId, origin, "password", agentId)
        .pipe(Effect.mapError((cause) => refused(stated(cause))));
      if (!password) {
        return yield* refused("Login password could not be resolved for this site.");
      }
      const totp = matched?.hasOneTimePassword
        ? yield* logins
            .secretFor(loginId, origin, "totp", agentId)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
      const username = matched?.username ?? "";
      return {
        itemId: loginId,
        website: origin,
        username,
        hasPassword: password.length > 0,
        twoStepCode: totp,
        injectValues: {
          username,
          password,
          totp,
        },
      };
    }

    const origin = normalizeOrigin(website);
    if (!origin) {
      return yield* refused("A valid website origin is required to resolve login credentials.");
    }
    const allowedLogin = service.items
      .listForAgent(agentId)
      .logins.find((entry) => entry.id === loginId);
    if (!allowedLogin) {
      return yield* refused("Login not found or not accessible to this agent.");
    }
    if (
      !localLoginMatchesOrigin(
        { website: allowedLogin.website, autofill: localLoginAutofillById(allowedLogin.id) },
        origin,
      )
    ) {
      return yield* refused(
        "Login does not match the requested website origin or autofill policy.",
      );
    }
    const password = yield* service.logins
      .secretFor(allowedLogin.id, origin, "password", agentId)
      .pipe(Effect.mapError((cause) => refused(stated(cause))));
    if (!password) {
      return yield* refused("Login password could not be resolved for this site.");
    }
    const totp = allowedLogin.hasTwoStepKey
      ? yield* service.logins
          .secretFor(allowedLogin.id, origin, "totp", agentId)
          .pipe(Effect.orElseSucceed(() => null))
      : null;
    return {
      itemId: allowedLogin.id,
      website: allowedLogin.website,
      username: allowedLogin.username,
      hasPassword: password.length > 0,
      twoStepCode: totp,
      injectValues: {
        username: allowedLogin.username,
        password,
        totp,
      },
    };
  });

  const resolveZeroExposureLogin = Effect.fn("OpenBot.resolveZeroExposureLogin")(function* (
    input: ResolveZeroExposureLoginInput,
  ): Effect.fn.Return<ZeroExposureLoginResolution, OpenBotChannelError> {
    const origin = normalizeOrigin(input.website);
    if (input.itemId) {
      return yield* resolveLoginById(input.itemId, origin, input.agentId);
    }

    const localMatch = service.items
      .listForAgent(input.agentId)
      .logins.find((entry) =>
        localLoginMatchesOrigin(
          { website: entry.website, autofill: localLoginAutofillById(entry.id) },
          origin,
        ),
      );
    if (localMatch) {
      return yield* resolveLoginById(localMatch.id, origin, input.agentId);
    }

    const externalMatches = yield* logins
      .loginsFor(origin, input.agentId)
      .pipe(Effect.orElseSucceed(() => null));
    if (externalMatches && externalMatches.length > 0) {
      return yield* resolveLoginById(externalMatches[0]!.id, origin, input.agentId);
    }

    const decision = yield* requestSecretApproval({
      kind: "login",
      agentId: input.agentId,
      website: origin,
      itemId: null,
      label: origin || input.website,
      reason: input.reason ?? `Sign in to ${origin || input.website}`,
      fields: ["username", "password"],
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });

    if (decision.itemId && !decision.manualSecret) {
      return yield* resolveLoginById(decision.itemId, origin, input.agentId);
    }
    if (!decision.manualSecret) {
      return yield* refused("No login password was supplied.");
    }
    const username = decision.manualUsername ?? "";
    return {
      itemId: decision.itemId,
      website: origin,
      username,
      hasPassword: true,
      twoStepCode: null,
      injectValues: {
        username,
        password: decision.manualSecret,
        totp: null,
      },
    };
  });

  const resolveZeroExposureCard = Effect.fn("OpenBot.resolveZeroExposureCard")(function* (
    input: ResolveZeroExposureCardInput,
  ): Effect.fn.Return<ZeroExposureCardResolution, OpenBotChannelError> {
    const page = normalizeOrigin(input.website);
    const frames = input.frames && input.frames.length > 0 ? input.frames : [page];

    if (input.itemId && isLinkCardId(input.itemId)) {
      pruneExpiredLinkCards();
      let entry = linkPaymentCards.get(input.itemId);
      if (entry && entry.agentId !== input.agentId) {
        return yield* refused("Link card is not accessible to this agent.");
      }
      if (!entry && input.itemId.startsWith(LINK_CARD_ID_PREFIX)) {
        if (!linkAccount.connected()) {
          return yield* refused(
            "Link is not connected. Ask the user to connect Link in Server settings > Vault > Cards, or use a saved card.",
          );
        }
        const liveCard = yield* linkAccount
          .card(input.itemId)
          .pipe(Effect.mapError((error) => refused(`Link card failed: ${error.message}`)));
        if (!liveCard) {
          return yield* refused(
            "Link has no approved card with this id. Call request_link_payment first.",
          );
        }
        const parsedValidUntil = liveCard.validUntil ? Date.parse(liveCard.validUntil) : NaN;
        const ttlMs =
          Number.isFinite(parsedValidUntil) && parsedValidUntil > nowMs()
            ? parsedValidUntil - nowMs()
            : LINK_CARD_TTL_MS;
        registerLinkPaymentCard({
          cardId: input.itemId,
          agentId: input.agentId,
          merchantName: normalizeOrigin(liveCard.merchantUrl) || "Link merchant",
          merchantUrl: liveCard.merchantUrl,
          amount: 0,
          currency: "USD",
          ttlMs,
          secret: {
            number: liveCard.secret.number,
            nameOnCard: liveCard.secret.nameOnCard,
            expMonth: liveCard.secret.expMonth,
            expYear: liveCard.secret.expYear,
            securityCode: liveCard.secret.securityCode,
            brand: normalizeLinkCardBrand(liveCard.brand),
            last4: liveCard.secret.number.slice(-4),
          },
        });
        entry = linkPaymentCards.get(input.itemId);
      }
      if (!entry) {
        return yield* refused(
          "Link has no approved card with this id. Call request_link_payment first.",
        );
      }
      if (!page || !isOnLinkMerchant(entry.merchantUrl, page)) {
        return yield* refused(
          `Link card is only approved for ${entry.merchantOrigin}, not ${page || input.website}.`,
        );
      }
      let secret = entry.secret;
      if (!secret && input.itemId.startsWith(LINK_CARD_ID_PREFIX) && linkAccount.connected()) {
        const liveCard = yield* linkAccount
          .card(input.itemId)
          .pipe(Effect.mapError((error) => refused(`Link card failed: ${error.message}`)));
        if (liveCard) {
          secret = {
            number: liveCard.secret.number,
            nameOnCard: liveCard.secret.nameOnCard,
            expMonth: liveCard.secret.expMonth,
            expYear: liveCard.secret.expYear,
            securityCode: liveCard.secret.securityCode,
            brand: normalizeLinkCardBrand(liveCard.brand),
            last4: liveCard.secret.number.slice(-4),
          };
          registerLinkPaymentCard({
            cardId: entry.cardId,
            agentId: entry.agentId,
            merchantName: entry.merchantName,
            merchantUrl: liveCard.merchantUrl || entry.merchantUrl,
            amount: entry.amount,
            currency: entry.currency,
            ttlMs: Math.max(1_000, entry.expiresAtMs - nowMs()),
            secret,
          });
          entry = linkPaymentCards.get(entry.cardId) ?? entry;
        }
      }
      if (!secret) {
        return yield* refused(
          `Link payment for ${entry.merchantName} was approved, but live Stripe Link virtual card details are unavailable on this host. Complete checkout with request_takeover or use a saved Vault card.`,
        );
      }
      const digits = secret.number.replace(/[^0-9]/gu, "");
      const last4 = secret.last4 ?? digits.slice(-4);
      const unapprovedFrames = frames.filter(
        (frame) =>
          frame !== page &&
          !isOnLinkMerchant(entry.merchantUrl, frame) &&
          entry.approvedFrames.get(page)?.has(frame) !== true,
      );
      if (unapprovedFrames.length > 0) {
        yield* requestSecretApproval({
          kind: "card",
          agentId: input.agentId,
          website: page,
          itemId: entry.cardId,
          label: `Link card for ${entry.merchantName}`,
          reason:
            input.reason ??
            `Fill the one-time Link card •••• ${last4} on ${page}. You approved this payment in Link for ${entry.merchantUrl || entry.merchantName}. The card fields are in frames from ${unapprovedFrames.join(", ")}.`,
          fields: ["number", "nameOnCard", "expMonth", "expYear", "securityCode"],
          ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        });
        const approvedForPage = entry.approvedFrames.get(page) ?? new Set<string>();
        for (const frame of unapprovedFrames) approvedForPage.add(frame);
        entry.approvedFrames.set(page, approvedForPage);
      }
      return {
        itemId: entry.cardId,
        website: page,
        label: `Link (${entry.merchantName})`,
        brand: secret.brand ?? null,
        last4,
        expMonth: secret.expMonth,
        expYear: secret.expYear,
        injectValues: {
          number: secret.number,
          nameOnCard: secret.nameOnCard,
          expMonth: secret.expMonth,
          expYear: secret.expYear,
          securityCode: secret.securityCode,
        },
      };
    }

    const agentCards = service.items.listForAgent(input.agentId).cards;

    let candidate = input.itemId
      ? agentCards.find((entry) => entry.id === input.itemId)
      : agentCards.find((entry) => service.items.cardFillApproved(entry.id, page, frames));

    if (input.itemId && !candidate) {
      return yield* refused("Card not found or not accessible to this agent.");
    }

    let chosenCardId = candidate?.id ?? null;
    const preApproved =
      chosenCardId !== null && service.items.cardFillApproved(chosenCardId, page, frames);

    if (!preApproved) {
      const decision = yield* requestSecretApproval({
        kind: "card",
        agentId: input.agentId,
        website: page,
        itemId: chosenCardId,
        label: candidate
          ? candidate.label || candidate.nameOnCard || `•••• ${candidate.last4}`
          : `Payment card for ${page}`,
        reason: input.reason ?? `Fill payment card on ${page}`,
        fields: ["number", "nameOnCard", "expMonth", "expYear", "securityCode"],
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
      chosenCardId = decision.itemId ?? chosenCardId;
      if (!chosenCardId) {
        return yield* refused("No payment card was selected.");
      }
      candidate = service.items
        .listForAgent(input.agentId)
        .cards.find((entry) => entry.id === chosenCardId);
      if (!candidate) {
        return yield* refused("Selected payment card is not accessible to this agent.");
      }
      yield* service.items
        .approveCardFill(chosenCardId, page, frames)
        .pipe(Effect.mapError((cause) => refused(stated(cause))));
    }

    if (!chosenCardId || !candidate) {
      return yield* refused("Payment card not found.");
    }
    const secret = service.items.cardSecret(chosenCardId, input.agentId);
    if (!secret) {
      return yield* refused("Card secret is unavailable for this agent.");
    }

    return {
      itemId: chosenCardId,
      website: page,
      label: candidate.label,
      brand: candidate.brand,
      last4: candidate.last4,
      expMonth: secret.expMonth,
      expYear: secret.expYear,
      injectValues: {
        number: secret.number,
        nameOnCard: secret.nameOnCard,
        expMonth: secret.expMonth,
        expYear: secret.expYear,
        securityCode: secret.securityCode,
      },
    };
  });

  const resolveApprovedApiKey = Effect.fn("OpenBot.resolveApprovedApiKey")(function* (
    input: ResolveApprovedApiKeyInput,
  ): Effect.fn.Return<ApprovedApiKeyResolution, OpenBotChannelError> {
    const requestedName = normalizeApiKeyName(input.name);
    const availableKeys = service.items.apiKeys(input.agentId);
    const existing = availableKeys.find(
      (entry) => normalizeApiKeyName(entry.name) === requestedName,
    );
    if (existing) {
      const summaryItem = service
        .state()
        .items.find(
          (item) => item.kind === "apiKey" && normalizeApiKeyName(item.name) === requestedName,
        );
      return {
        itemId: summaryItem?.id ?? null,
        name: existing.name,
        masked: maskSecret(existing.value),
        value: existing.value,
        source: "vault",
      };
    }

    const decision = yield* requestSecretApproval({
      kind: "apiKey",
      agentId: input.agentId,
      website: null,
      itemId: null,
      label: requestedName,
      reason: input.reason,
      fields: ["key"],
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });

    if (decision.itemId && !decision.manualSecret) {
      const summaryItem = service
        .state()
        .items.find((item) => item.kind === "apiKey" && item.id === decision.itemId);
      if (!summaryItem || summaryItem.kind !== "apiKey") {
        return yield* refused("Selected Vault item is not an API key.");
      }
      const value = yield* Effect.try({
        try: () => service.reveal({ id: summaryItem.id, field: "key" }),
        catch: (cause) => refused(stated(cause)),
      });
      return {
        itemId: summaryItem.id,
        name: summaryItem.name,
        masked: maskSecret(value),
        value,
        source: "vault",
      };
    }

    if (!decision.manualSecret) {
      return yield* refused("No API key value was provided.");
    }
    return {
      itemId: decision.itemId,
      name: requestedName,
      masked: maskSecret(decision.manualSecret),
      value: decision.manualSecret,
      source: decision.saveToVault ? "vault" : "manual",
    };
  });

  const writeSecretToIsolatedFile = Effect.fn("OpenBot.writeSecretToIsolatedFile")(function* (
    name: string,
    value: string,
  ): Effect.fn.Return<{ readonly path: string }, OpenBotChannelError> {
    yield* fs
      .makeDirectory(vaultSecretsDir, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError((cause) => refused(stated(cause))));
    const fileId = yield* random.uuidV4();
    const safeName = sanitizeSecretFileName(name);
    const filePath = path.join(vaultSecretsDir, `${safeName}-${fileId}`);
    yield* fs
      .writeFileString(filePath, value, { mode: 0o600 })
      .pipe(Effect.mapError((cause) => refused(stated(cause))));
    yield* fs.chmod(filePath, 0o600).pipe(Effect.mapError((cause) => refused(stated(cause))));
    return { path: filePath };
  });

  const lookupLoginMetadata = Effect.fn("OpenBot.lookupLoginMetadata")(function* (
    website: string,
    agentId: string,
  ): Effect.fn.Return<readonly VaultLoginMetadata[], OpenBotChannelError> {
    const origin = normalizeOrigin(website);
    const results: VaultLoginMetadata[] = [];
    const seen = new Set<string>();

    const localLogins = service.items.listForAgent(agentId).logins;
    const summaryById = new Map(
      service
        .state()
        .items.filter((item) => item.kind === "login")
        .map((item) => [item.id, item]),
    );
    for (const entry of localLogins) {
      if (
        !origin ||
        localLoginMatchesOrigin(
          { website: entry.website, autofill: localLoginAutofillById(entry.id) },
          origin,
        )
      ) {
        const summary = summaryById.get(entry.id);
        seen.add(`vault:${entry.id}`);
        results.push({
          id: entry.id,
          title: entry.website,
          site: entry.website,
          username: entry.username,
          hasPassword: summary?.hasPassword ?? true,
          hasTwoStep: entry.hasTwoStepKey,
          provider: "vault",
        });
      }
    }

    if (origin) {
      const routed = yield* logins
        .loginsFor(origin, agentId)
        .pipe(Effect.orElseSucceed(() => null));
      if (routed) {
        for (const entry of routed) {
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
          results.push({
            id: entry.id,
            title: entry.title || origin,
            site: origin,
            username: entry.username ?? "",
            hasPassword: true,
            hasTwoStep: entry.hasOneTimePassword,
            provider: loginProviderForId(entry.id),
          });
        }
      }
    }

    return results;
  });

  const lookupLogin = Effect.fn("OpenBot.lookupLogin")(function* (
    website: string,
    agentId: string,
    itemId?: string | null,
  ): Effect.fn.Return<ZeroExposureLoginResolution | null, OpenBotChannelError> {
    const origin = normalizeOrigin(website);
    if (itemId) {
      return yield* resolveLoginById(itemId, origin, agentId);
    }
    const localMatch = service.items
      .listForAgent(agentId)
      .logins.find((entry) =>
        localLoginMatchesOrigin(
          { website: entry.website, autofill: localLoginAutofillById(entry.id) },
          origin,
        ),
      );
    if (localMatch) {
      return yield* resolveLoginById(localMatch.id, origin, agentId);
    }
    const externalMatches = yield* logins
      .loginsFor(origin, agentId)
      .pipe(Effect.orElseSucceed(() => null));
    if (externalMatches && externalMatches.length > 0) {
      return yield* resolveLoginById(externalMatches[0]!.id, origin, agentId);
    }
    return null;
  });

  const action = Effect.fn("OpenBot.vaultAction")(function* (
    input: OpenBotVaultAction,
  ): Effect.fn.Return<OpenBotVaultResult, OpenBotChannelError> {
    switch (input._tag) {
      case "save": {
        const requestedAutofill =
          typeof input.item === "object" &&
          input.item !== null &&
          "kind" in input.item &&
          (input.item as { readonly kind?: unknown }).kind === "login" &&
          "autofill" in input.item
            ? localLoginAutofillOf(input.item)
            : null;
        const priorLoginIds = new Set(
          service
            .state()
            .items.filter((item) => item.kind === "login")
            .map((item) => item.id),
        );
        const parsed = yield* Effect.try({
          try: () => decodeVaultSaveInput(normalizeVaultSaveItem(input.item)),
          catch: (cause) => refused(stated(cause)),
        });
        registerVaultSaveSecrets(parsed);
        yield* service.save(parsed).pipe(Effect.mapError((cause) => refused(stated(cause))));
        if (parsed.kind === "login" && requestedAutofill !== null) {
          const savedId =
            parsed.id ??
            service
              .state()
              .items.find((item) => item.kind === "login" && !priorLoginIds.has(item.id))?.id ??
            null;
          if (savedId !== null) {
            loginAutofillPolicies = { ...loginAutofillPolicies, [savedId]: requestedAutofill };
            yield* persistLoginAutofillPolicies();
          }
        }
        yield* audit({
          actor: "owner",
          action: "vault.save",
          target: parsed.id ?? parsed.kind,
          summary: `Saved vault ${parsed.kind} item`,
          outcome: "succeeded",
        });
        return { _tag: "state", snapshot: snapshot() };
      }
      case "delete": {
        yield* service.delete(input.id).pipe(Effect.mapError((cause) => refused(stated(cause))));
        if (input.id in loginAutofillPolicies) {
          const nextPolicies = { ...loginAutofillPolicies };
          delete nextPolicies[input.id];
          loginAutofillPolicies = nextPolicies;
          yield* persistLoginAutofillPolicies();
        }
        yield* audit({
          actor: "owner",
          action: "vault.delete",
          target: input.id,
          summary: `Deleted vault item ${input.id}`,
          outcome: "succeeded",
        });
        return { _tag: "state", snapshot: snapshot() };
      }
      case "reveal": {
        const parsed = yield* Effect.try({
          try: () => decodeVaultSecretRequest({ id: input.id, field: input.field }),
          catch: (cause) => refused(stated(cause)),
        });
        const value = yield* Effect.try({
          try: () => service.reveal(parsed),
          catch: (cause) => refused(stated(cause)),
        });
        registerVaultRevealSecret(input.field, value);
        yield* audit({
          actor: "owner",
          action: "vault.reveal",
          target: input.id,
          summary: `Revealed vault field "${input.field}"`,
          outcome: "succeeded",
        });
        return { _tag: "secret", value };
      }
      case "codes": {
        const { codes } = yield* service
          .codes()
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "codes", codes };
      }
      case "importCsv": {
        if (Buffer.byteLength(input.csv, "utf8") > VAULT_CSV_LIMIT) {
          return yield* refused("CSV import exceeds the 4 MB size limit.");
        }
        registerVaultCsvSecrets(input.csv);
        const imported = yield* service
          .importCsv(input.csv)
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        const importedCount = imported?.imported ?? 0;
        const skippedCount = imported?.skipped ?? 0;
        yield* audit({
          actor: "owner",
          action: "vault.import-csv",
          target: "vault",
          summary: `Imported ${importedCount} vault items (${skippedCount} skipped)`,
          outcome: "succeeded",
        });
        return {
          _tag: "imported",
          imported: importedCount,
          skipped: skippedCount,
          snapshot: snapshot(),
        };
      }
      case "reset": {
        yield* service.reset().pipe(Effect.mapError((cause) => refused(stated(cause))));
        loginAutofillPolicies = {};
        yield* fs.remove(loginPoliciesFile, { force: true }).pipe(Effect.ignore);
        yield* audit({
          actor: "owner",
          action: "vault.reset",
          target: "vault",
          summary: "Reset local OpenBot vault",
          outcome: "succeeded",
        });
        return { _tag: "state", snapshot: snapshot() };
      }
      case "reload": {
        yield* service.reload();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "bitwardenConnect": {
        yield* bitwarden
          .connectWithApiKey({
            serverUrl: input.serverUrl,
            clientId: input.clientId,
            clientSecret: input.clientSecret,
            masterPassword: input.masterPassword,
          })
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        yield* audit({
          actor: "owner",
          action: "vault.provider-connect",
          target: "bitwarden",
          summary: "Connected Bitwarden password manager",
          outcome: "succeeded",
        });
        return { _tag: "state", snapshot: snapshot() };
      }
      case "bitwardenConnectCli": {
        const sessionKey = input.sessionKey.trim();
        if (!sessionKey) {
          return yield* refused("Bitwarden CLI session key is required.");
        }
        yield* bitwarden
          .connect(sessionKey)
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        yield* audit({
          actor: "owner",
          action: "vault.provider-connect",
          target: "bitwarden-cli",
          summary: "Connected Bitwarden via local CLI session",
          outcome: "succeeded",
        });
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "bitwardenDisconnect": {
        yield* bitwarden.disconnect().pipe(Effect.mapError((cause) => refused(stated(cause))));
        yield* audit({
          actor: "owner",
          action: "vault.provider-disconnect",
          target: "bitwarden",
          summary: "Disconnected Bitwarden password manager",
          outcome: "succeeded",
        });
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "bitwardenRefresh": {
        if (bitwarden.connected()) {
          yield* bitwarden
            .loginsFor("https://openbot.invalid")
            .pipe(Effect.mapError((cause) => refused(stated(cause))));
        } else {
          yield* bitwarden.load();
        }
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordConnect": {
        onePasswordDesktopError = null;
        const next = yield* onePassword.connectWithToken(input.serviceAccountToken);
        if (next.state !== "connected") {
          return yield* refused(next.error ?? "Unable to connect 1Password.");
        }
        yield* audit({
          actor: "owner",
          action: "vault.provider-connect",
          target: "1password",
          summary: "Connected 1Password service account",
          outcome: "succeeded",
        });
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordDesktopConnect": {
        onePasswordDesktopError = null;
        yield* onePassword.checkSetup().pipe(Effect.ignore);
        const currentOp = onePasswordStatus();
        if (!currentOp.cliAvailable) {
          onePasswordDesktopError = `1Password CLI (op) is not installed on this host. Install via: ${onePasswordInstallHintForPlatform(platform)}`;
          changed();
          return { _tag: "state", snapshot: snapshot() };
        }
        const next = yield* onePassword.connect({
          accountId: input.account?.trim() || null,
        });
        if (next.state === "choose-account") {
          changed();
          return { _tag: "state", snapshot: snapshot() };
        }
        if (next.state !== "connected") {
          onePasswordDesktopError =
            next.error ??
            "Could not connect to the 1Password desktop app. Ensure 1Password CLI desktop integration is enabled.";
          changed();
          return { _tag: "state", snapshot: snapshot() };
        }
        yield* audit({
          actor: "owner",
          action: "vault.provider-connect",
          target: "1password-desktop",
          summary: "Connected 1Password desktop integration",
          outcome: "succeeded",
        });
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordDesktopCancel": {
        onePasswordDesktopError = null;
        onePassword.cancel();
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordDisconnect": {
        onePasswordDesktopError = null;
        yield* onePassword.disconnect().pipe(Effect.mapError((cause) => refused(stated(cause))));
        yield* audit({
          actor: "owner",
          action: "vault.provider-disconnect",
          target: "1password",
          summary: "Disconnected 1Password service account",
          outcome: "succeeded",
        });
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordInstallCheck": {
        yield* onePassword.checkSetup();
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordInstallCli": {
        const next = yield* onePassword.installCli();
        changed();
        if (next.error) {
          return yield* refused(next.error);
        }
        return { _tag: "state", snapshot: snapshot() };
      }
      case "onePasswordOpenApp": {
        yield* onePassword.openApp().pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassStatus": {
        yield* refreshProtonPassCliStatus();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassConfigure": {
        if (input.vaultName !== undefined) {
          protonPassVaultOverride = input.vaultName.trim() || null;
        }
        if (input.cliPath !== undefined) {
          protonPassCustomCliPath = input.cliPath.trim() || null;
        }
        yield* persistProtonPassConfig();
        yield* refreshProtonPassCliStatus();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassConnect": {
        const method = input.extraPassword?.trim()
          ? ({ kind: "extra-password", password: input.extraPassword } as const)
          : input.key?.trim()
            ? ({ kind: "key", key: input.key } as const)
            : ({ kind: "browser" } as const);
        const next = yield* passwordManagers
          .connect({ manager: "protonpass", method })
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        if (next.state === "failed" && next.error) {
          return yield* refused(next.error);
        }
        yield* audit({
          actor: "owner",
          action: "vault.provider-connect",
          target: "protonpass",
          summary: "Connected Proton Pass password manager",
          outcome: "succeeded",
        });
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassCancel": {
        yield* passwordManagers
          .cancel("protonpass")
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassInstallCli": {
        if (protonPassInstallingCli) {
          return { _tag: "state", snapshot: snapshot() };
        }
        yield* Effect.abortSignal.pipe(
          Effect.flatMap((signal) => installProtonPassManaged(signal)),
          Effect.scoped,
          Effect.mapError((cause) => refused(stated(cause))),
        );
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassSync": {
        yield* refreshProtonPassCliStatus();
        if (!protonPassCliAvailable) {
          return yield* refused(
            protonPassLocalError ?? "Proton Pass CLI is not installed or not in PATH.",
          );
        }
        if (!protonPass.connected()) {
          return yield* refused("Connect Proton Pass before syncing.");
        }
        yield* protonPass
          .loginsFor("https://openbot.invalid")
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "protonPassDisconnect": {
        yield* passwordManagers
          .disconnect("protonpass")
          .pipe(Effect.mapError((cause) => refused(stated(cause))));
        protonPassVaultOverride = null;
        protonPassCustomCliPath = null;
        protonPassLocalError = null;
        yield* persistProtonPassConfig();
        protonPassCliAvailable =
          (yield* findManagedProtonPassCli(fs, path, protonPassCliDir, platform)) !== null ||
          (yield* executableOnPath(fs, path, defaultPassBinary, env, platform));
        yield* audit({
          actor: "owner",
          action: "vault.provider-disconnect",
          target: "protonpass",
          summary: "Disconnected Proton Pass password manager",
          outcome: "succeeded",
        });
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "respondSecretRequest": {
        const entry = pendingRequests.get(input.requestId);
        if (!entry) {
          return yield* refused("Secret request not found or already resolved.");
        }
        if (!input.approved) {
          pendingRequests.delete(input.requestId);
          yield* Deferred.fail(entry.deferred, refused("Secret request was denied by user.")).pipe(
            Effect.ignore,
          );
          if (options?.onSecretApprovalResolved) {
            yield* options.onSecretApprovalResolved(entry.request, false).pipe(Effect.ignore);
          }
          yield* audit({
            actor: "owner",
            action: "vault.secret-approval",
            target: `agent:${entry.request.agentId}`,
            summary: `Denied secret request "${entry.request.label}" (${entry.request.kind})`,
            outcome: "denied",
          });
          changed();
          return { _tag: "state", snapshot: snapshot() };
        }

        let resolvedItemId = input.itemId?.trim() || entry.request.itemId || null;
        const normalizedManualSecret =
          input.manualSecret === undefined ? null : input.manualSecret.replace(/\r\n?/gu, "\n");
        const manualSecret = normalizedManualSecret?.trim() ? normalizedManualSecret : null;
        const manualUsername = input.manualUsername?.trim() ?? null;
        const saveToVault = input.saveToVault === true;

        if (saveToVault && manualSecret) {
          const agent = { id: entry.request.agentId, name: undefined };
          if (
            entry.request.kind === "login" ||
            (entry.request.kind === "vaultItem" && entry.request.website)
          ) {
            const targetSite = entry.request.website || normalizeOrigin(entry.request.label);
            if (targetSite) {
              const saved = yield* service.items
                .saveLogin(
                  {
                    origin: targetSite,
                    username: manualUsername ?? "",
                    password: manualSecret,
                  },
                  agent,
                )
                .pipe(Effect.mapError((cause) => refused(stated(cause))));
              resolvedItemId = saved.id;
            }
          } else if (entry.request.kind === "apiKey" || entry.request.kind === "vaultItem") {
            const saved = yield* service.items
              .saveApiKey(
                {
                  name: normalizeApiKeyName(entry.request.label),
                  key: manualSecret,
                  notes: entry.request.reason,
                },
                agent,
                false,
              )
              .pipe(Effect.mapError((cause) => refused(stated(cause))));
            resolvedItemId = saved.id;
          }
        }

        pendingRequests.delete(input.requestId);

        const decision: SecretApprovalDecision = {
          approved: true,
          requestId: input.requestId,
          itemId: resolvedItemId,
          manualSecret,
          manualUsername,
          saveToVault,
        };
        yield* Deferred.succeed(entry.deferred, decision).pipe(Effect.ignore);
        if (options?.onSecretApprovalResolved) {
          yield* options.onSecretApprovalResolved(entry.request, true).pipe(Effect.ignore);
        }
        yield* audit({
          actor: "owner",
          action: "vault.secret-approval",
          target: `agent:${entry.request.agentId}`,
          summary: `Approved secret request "${entry.request.label}" (${entry.request.kind})`,
          outcome: "succeeded",
        });
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "dismissSecretRequest": {
        const entry = pendingRequests.get(input.requestId);
        if (entry) {
          pendingRequests.delete(input.requestId);
          yield* Deferred.fail(
            entry.deferred,
            refused("Secret request was dismissed by user."),
          ).pipe(Effect.ignore);
          if (options?.onSecretApprovalResolved) {
            yield* options.onSecretApprovalResolved(entry.request, false).pipe(Effect.ignore);
          }
          yield* audit({
            actor: "owner",
            action: "vault.secret-dismiss",
            target: `agent:${entry.request.agentId}`,
            summary: `Dismissed secret request "${entry.request.label}" (${entry.request.kind})`,
            outcome: "denied",
          });
          changed();
        }
        return { _tag: "state", snapshot: snapshot() };
      }
      case "linkAccountStatus": {
        return { _tag: "state", snapshot: snapshot() };
      }
      case "linkAccountConnect": {
        const nextStatus = yield* linkAccount.connect();
        yield* audit({
          actor: "owner",
          action: "vault.link-connect",
          target: nextStatus.email ?? "link",
          summary:
            nextStatus.state === "connected"
              ? `Connected Link account (${nextStatus.email ?? "link"})`
              : nextStatus.state === "pending"
                ? "Started Stripe Link device authorization"
                : `Stripe Link connection failed (${nextStatus.error ?? "unknown error"})`,
          outcome: nextStatus.error ? "failed" : "succeeded",
        });
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "linkAccountDisconnect": {
        linkPaymentCards.clear();
        yield* linkAccount
          .disconnect()
          .pipe(Effect.mapError((cause) => refused(stated(cause.cause))));
        yield* audit({
          actor: "owner",
          action: "vault.link-disconnect",
          target: "link",
          summary: "Disconnected Link account",
          outcome: "succeeded",
        });
        changed();
        return { _tag: "state", snapshot: snapshot() };
      }
      case "linkAccountSetStatus": {
        if (input.state === "disconnected") {
          yield* linkAccount.cancel();
          changed();
          return { _tag: "state", snapshot: snapshot() };
        }
        return yield* refused(
          "Link account status is managed by Stripe Link OAuth; use linkAccountConnect or linkAccountDisconnect.",
        );
      }
    }
  });

  // Mirrors OpenBot's local-device vs host vault scope separation (vault-handlers.ts:78-176).
  const scopedAction = Effect.fn("OpenBot.vaultScopedAction")(function* (
    scope: BotVaultScope,
    input: OpenBotVaultAction,
    serverId?: string | null,
  ): Effect.fn.Return<OpenBotVaultResult, OpenBotChannelError> {
    if (scope === "local") {
      if (serverId) {
        return yield* refused("Local vault scope cannot target a remote server.");
      }
      if (!hasSeparateLocalVault) {
        switch (input._tag) {
          case "save":
          case "delete":
          case "reveal":
          case "codes":
          case "importCsv":
          case "reset":
          case "reload":
            return yield* action(input);
          default:
            return yield* refused("This vault action requires host scope.");
        }
      }
      switch (input._tag) {
        case "reload": {
          yield* localService.reload();
          return { _tag: "state", snapshot: localSnapshot() };
        }
        case "save": {
          const parsed = yield* Effect.try({
            try: () => decodeVaultSaveInput(normalizeVaultSaveItem(input.item)),
            catch: (cause) => refused(stated(cause)),
          });
          registerVaultSaveSecrets(parsed);
          yield* localService.save(parsed).pipe(Effect.mapError((cause) => refused(stated(cause))));
          yield* audit({
            actor: "owner",
            action: "vault.local.save",
            target: parsed.id ?? parsed.kind,
            summary: `Saved local-device vault ${parsed.kind} item`,
            outcome: "succeeded",
          });
          return { _tag: "state", snapshot: localSnapshot() };
        }
        case "delete": {
          yield* localService
            .delete(input.id)
            .pipe(Effect.mapError((cause) => refused(stated(cause))));
          yield* audit({
            actor: "owner",
            action: "vault.local.delete",
            target: input.id,
            summary: `Deleted local-device vault item ${input.id}`,
            outcome: "succeeded",
          });
          return { _tag: "state", snapshot: localSnapshot() };
        }
        case "reveal": {
          const parsed = yield* Effect.try({
            try: () => decodeVaultSecretRequest({ id: input.id, field: input.field }),
            catch: (cause) => refused(stated(cause)),
          });
          const value = yield* Effect.try({
            try: () => localService.reveal(parsed),
            catch: (cause) => refused(stated(cause)),
          });
          registerVaultRevealSecret(input.field, value);
          yield* audit({
            actor: "owner",
            action: "vault.local.reveal",
            target: input.id,
            summary: `Revealed local-device vault field "${input.field}"`,
            outcome: "succeeded",
          });
          return { _tag: "secret", value };
        }
        case "codes": {
          const { codes } = yield* localService
            .codes()
            .pipe(Effect.mapError((cause) => refused(stated(cause))));
          return { _tag: "codes", codes };
        }
        case "importCsv": {
          if (Buffer.byteLength(input.csv, "utf8") > VAULT_CSV_LIMIT) {
            return yield* refused("CSV import exceeds the 4 MB size limit.");
          }
          registerVaultCsvSecrets(input.csv);
          const imported = yield* localService
            .importCsv(input.csv)
            .pipe(Effect.mapError((cause) => refused(stated(cause))));
          return {
            _tag: "imported",
            imported: imported?.imported ?? 0,
            skipped: imported?.skipped ?? 0,
            snapshot: localSnapshot(),
          };
        }
        case "reset": {
          yield* localService.reset().pipe(Effect.mapError((cause) => refused(stated(cause))));
          yield* audit({
            actor: "owner",
            action: "vault.local.reset",
            target: "local-vault",
            summary: "Reset local-device OpenBot vault",
            outcome: "succeeded",
          });
          return { _tag: "state", snapshot: localSnapshot() };
        }
        default:
          return yield* refused("This vault action requires host scope.");
      }
    }

    if (!serverId) {
      return yield* action(input);
    }

    const remoteHost = options?.remoteHost;
    if (!remoteHost) {
      return yield* refused("Remote host vault bridge is not configured on this server.");
    }
    switch (input._tag) {
      case "reload": {
        return { _tag: "state", snapshot: yield* remoteHost.list(serverId) };
      }
      case "save": {
        const parsed = yield* Effect.try({
          try: () => decodeVaultSaveInput(normalizeVaultSaveItem(input.item)),
          catch: (cause) => refused(stated(cause)),
        });
        registerVaultSaveSecrets(parsed);
        return { _tag: "state", snapshot: yield* remoteHost.save(serverId, parsed) };
      }
      case "delete": {
        return { _tag: "state", snapshot: yield* remoteHost.delete(serverId, input.id) };
      }
      case "reveal": {
        const parsed = yield* Effect.try({
          try: () => decodeVaultSecretRequest({ id: input.id, field: input.field }),
          catch: (cause) => refused(stated(cause)),
        });
        const value = yield* remoteHost.reveal(serverId, parsed);
        registerVaultRevealSecret(input.field, value);
        return { _tag: "secret", value };
      }
      case "codes": {
        if (!remoteHost.supportsCapability(serverId, "vault:v3")) {
          return { _tag: "codes", codes: [] };
        }
        const { codes } = yield* remoteHost.codes(serverId);
        return { _tag: "codes", codes };
      }
      case "importCsv": {
        if (!remoteHost.supportsCapability(serverId, "vault-import:v1")) {
          return yield* refused("The remote host does not support vault CSV import.");
        }
        if (input.csv.length > VAULT_IMPORT_CSV_LIMIT) {
          return yield* refused("CSV import exceeds the remote host size limit.");
        }
        registerVaultCsvSecrets(input.csv);
        const imported = yield* remoteHost.importCsv(serverId, input.csv);
        return {
          _tag: "imported",
          imported: imported.imported,
          skipped: imported.skipped,
          snapshot: imported.snapshot,
        };
      }
      case "reset": {
        return { _tag: "state", snapshot: yield* remoteHost.reset(serverId) };
      }
      default:
        return yield* refused(`Action "${input._tag}" is not supported on a remote host vault.`);
    }
  });

  return {
    service,
    localService,
    items: service.items,
    logins,
    bitwarden,
    onePassword,
    passwordManagers,
    protonPass,
    linkAccount,
    linkAccountStatus: (): OpenBotLinkAccountStatus => linkAccount.status(),
    requestLinkPayment,
    registerLinkPaymentCard,
    getLinkPaymentCard,
    snapshot,
    localSnapshot,
    action,
    scopedAction,
    requestSecretApproval,
    resolveZeroExposureLogin,
    resolveZeroExposureCard,
    resolveApprovedApiKey,
    writeSecretToIsolatedFile,
    cleanupExpiredSecrets,
    lookupLoginMetadata,
    lookupLogin,
  };
});
