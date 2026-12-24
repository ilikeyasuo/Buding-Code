import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { registerSecretValue } from "@t3tools/openbot-vendor/mcp-access";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotOutlookAccount,
  OpenBotOutlookAction,
  OpenBotOutlookApp,
  OpenBotOutlookPendingSendConfirmation,
  OpenBotOutlookResult,
  OpenBotOutlookSnapshot,
} from "@t3tools/contracts/openbotOutlook";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { routineCipher } from "./routineCipher.ts";

export const OPENBOT_OUTLOOK_OAUTH_CALLBACK_PATH = "/api/openbot/outlook/oauth/callback";
const MICROSOFT_GRAPH_API_URL = "https://graph.microsoft.com/v1.0";
const DEFAULT_MICROSOFT_CLIENT_ID = "178534fd-cf75-4eec-9579-fdfe51ae459a";
const DEFAULT_MICROSOFT_TENANT = "common";

const OAUTH_STATE_TTL_MS = 10 * 60_000;
const DEFAULT_SEND_CONFIRMATION_TIMEOUT_MS = 300_000;
const MAX_BODY_CHARS = 24_000;
const PREVIEW_BODY_LIMIT = 6_000;
const GRAPH_TIMEOUT_MS = 25_000;
const GRAPH_BODY_LIMIT = 4 * 1024 * 1024;
const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}(?:\.\d+)?))?(Z|[+-]\d{2}:\d{2})?$/u;

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/giu, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/giu, "\n")
    .replace(/<[^>]+>/gu, "")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

const timeZoneHeader = (timeZone: unknown): Record<string, string> | undefined => {
  if (typeof timeZone !== "string" || !timeZone.trim()) return undefined;
  const safe = timeZone.replace(/[^\x20-\x7e]|"/gu, "").trim();
  return safe ? { Prefer: `outlook.timezone="${safe}"` } : undefined;
};

const validateIsoDateTime = (
  value: string,
  field: string,
  edge: "start" | "end",
): Effect.Effect<string, OpenBotChannelError> => {
  const trimmed = value.trim();
  let normalized: string | null = null;
  if (ISO_DATE_ONLY.test(trimmed)) {
    normalized = edge === "start" ? `${trimmed}T00:00:00Z` : `${trimmed}T23:59:59Z`;
  } else {
    const match = ISO_DATE_TIME.exec(trimmed);
    if (match) {
      const [, date, hm, sec, tz] = match;
      normalized = `${date}T${hm}:${sec ?? "00"}${tz ?? "Z"}`;
    }
  }
  if (!normalized || Number.isNaN(Date.parse(normalized))) {
    return Effect.fail(refused(`${field} must be an ISO 8601 date or date-time.`));
  }
  return Effect.succeed(normalized);
};

const formatGraphBodyToText = (raw: unknown): string | null => {
  if (!isRecord(raw)) return null;
  const bodyObj = isRecord(raw.body) ? raw.body : null;
  if (!bodyObj) return null;
  const contentType =
    typeof bodyObj.contentType === "string" ? bodyObj.contentType.toLowerCase() : "";
  const rawContent = typeof bodyObj.content === "string" ? bodyObj.content : "";
  const text =
    contentType === "html" ? htmlToText(rawContent) : rawContent.replace(/\r\n/gu, "\n").trim();
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}\n…[truncated]` : text;
};

const formatAttendeeList = (raw: unknown): Array<Record<string, unknown>> =>
  Array.isArray(raw)
    ? raw
        .filter(isRecord)
        .filter((a) => typeof a.email === "string" && a.email.trim())
        .map((a) => ({
          emailAddress: {
            address: String(a.email).trim(),
            ...(typeof a.name === "string" ? { name: a.name } : {}),
          },
          type: a.type === "optional" || a.type === "resource" ? a.type : "required",
        }))
    : [];

const readResponseTextWithin = async (
  response: Response,
  limitBytes: number,
): Promise<
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: "too-large" | "read-error" }
> => {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limitBytes) {
    return { ok: false, reason: "too-large" };
  }
  if (!response.body) {
    try {
      const buf = new Uint8Array(await response.arrayBuffer());
      if (buf.byteLength > limitBytes) return { ok: false, reason: "too-large" };
      return { ok: true, text: Buffer.from(buf).toString("utf8") };
    } catch {
      return { ok: false, reason: "read-error" };
    }
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > limitBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too-large" };
      }
      chunks.push(next.value);
    }
  } catch {
    return { ok: false, reason: "read-error" };
  } finally {
    reader.releaseLock();
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
};

const OUTLOOK_APP_SCOPES: Readonly<Record<OpenBotOutlookApp, readonly string[]>> = {
  mail: ["offline_access", "openid", "profile", "User.Read", "Mail.ReadWrite", "Mail.Send"],
  calendar: ["offline_access", "openid", "profile", "User.Read", "Calendars.ReadWrite"],
};

interface StoredOutlookAccount {
  id: string;
  email: string;
  displayName: string | null;
  apps: OpenBotOutlookApp[];
  scopes: string[];
  connectedAt: string;
  expiresAt: string | null;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  status: "connected" | "expired" | "error";
  lastError: string | null;
  allowedAgentIds?: string[];
}

interface StoredOutlookFile {
  version: 1;
  oauth: {
    clientId: string | null;
    encryptedClientSecret: string | null;
    redirectUri: string | null;
    tenantId: string;
  };
  accounts: StoredOutlookAccount[];
}

interface PendingOAuthSession {
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly apps: readonly OpenBotOutlookApp[];
  readonly scopes: readonly string[];
  readonly expiresAt: number;
}

interface PendingSendEntry {
  readonly confirmation: OpenBotOutlookPendingSendConfirmation;
  readonly deferred: Deferred.Deferred<"send" | "cancel", OpenBotChannelError>;
}

export interface BotOutlookOptions {
  readonly httpFetch?: typeof fetch;
  readonly apiUrl?: string;
  readonly now?: () => number;
  readonly resolveOrigin?: () => Effect.Effect<string> | string;
}

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));
const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const base64UrlSha256 = (verifier: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return Buffer.from(digest).toString("base64url");
  });

const defaultFile = (): StoredOutlookFile => ({
  version: 1,
  oauth: {
    clientId: null,
    encryptedClientSecret: null,
    redirectUri: null,
    tenantId: DEFAULT_MICROSOFT_TENANT,
  },
  accounts: [],
});

const parseStoredFile = (raw: string, fallbackNowMs: number): StoredOutlookFile => {
  const fallback = defaultFile();
  try {
    const parsed = decodeUnknownJson(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return fallback;
    const rawOauth = isRecord(parsed.oauth) ? parsed.oauth : {};
    const accounts: StoredOutlookAccount[] = [];
    if (Array.isArray(parsed.accounts)) {
      for (const item of parsed.accounts) {
        if (
          isRecord(item) &&
          typeof item.id === "string" &&
          typeof item.email === "string" &&
          typeof item.encryptedAccessToken === "string"
        ) {
          accounts.push({
            id: item.id,
            email: item.email,
            displayName: typeof item.displayName === "string" ? item.displayName : null,
            apps: Array.isArray(item.apps)
              ? item.apps.filter(
                  (app): app is OpenBotOutlookApp => app === "mail" || app === "calendar",
                )
              : ["mail"],
            scopes: Array.isArray(item.scopes)
              ? item.scopes.filter((s): s is string => typeof s === "string")
              : [],
            connectedAt:
              typeof item.connectedAt === "string" ? item.connectedAt : isoFromMs(fallbackNowMs),
            expiresAt: typeof item.expiresAt === "string" ? item.expiresAt : null,
            encryptedAccessToken: item.encryptedAccessToken,
            encryptedRefreshToken:
              typeof item.encryptedRefreshToken === "string" ? item.encryptedRefreshToken : null,
            status:
              item.status === "expired" || item.status === "error" ? item.status : "connected",
            lastError: typeof item.lastError === "string" ? item.lastError : null,
            ...(Array.isArray(item.allowedAgentIds)
              ? {
                  allowedAgentIds: item.allowedAgentIds.filter(
                    (id): id is string => typeof id === "string" && id.trim().length > 0,
                  ),
                }
              : {}),
          });
        }
      }
    }
    return {
      version: 1,
      oauth: {
        clientId: typeof rawOauth.clientId === "string" ? rawOauth.clientId : null,
        encryptedClientSecret:
          typeof rawOauth.encryptedClientSecret === "string"
            ? rawOauth.encryptedClientSecret
            : null,
        redirectUri: typeof rawOauth.redirectUri === "string" ? rawOauth.redirectUri : null,
        tenantId:
          typeof rawOauth.tenantId === "string" && rawOauth.tenantId.trim().length > 0
            ? rawOauth.tenantId.trim()
            : DEFAULT_MICROSOFT_TENANT,
      },
      accounts,
    };
  } catch {
    return fallback;
  }
};

const safeSegment = (value: unknown, label: string): Effect.Effect<string, OpenBotChannelError> => {
  if (typeof value !== "string") return Effect.fail(refused(`${label} must be a string.`));
  const trimmed = value.trim();
  if (!trimmed || trimmed === "." || trimmed === ".." || trimmed.length > 512) {
    return Effect.fail(refused(`Invalid ${label}.`));
  }
  return Effect.succeed(trimmed);
};

const formatRecipientList = (raw: unknown): Array<{ emailAddress: { address: string } }> =>
  Array.isArray(raw)
    ? raw
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .slice(0, 50)
        .map((address) => ({ emailAddress: { address: address.trim() } }))
    : [];

const readEmailAddressList = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? raw.flatMap((item) => {
        if (!isRecord(item) || !isRecord(item.emailAddress)) return [];
        return typeof item.emailAddress.address === "string" ? [item.emailAddress.address] : [];
      })
    : [];

const MESSAGE_SUMMARY_SELECT =
  "id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,lastModifiedDateTime,isRead,isDraft,hasAttachments,bodyPreview,importance,flag,categories";

export const makeBotOutlook = Effect.fn("OpenBot.outlook")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotOutlookOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* ServerSecretStore;
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const key = yield* secrets.getOrCreateRandom("openbot-outlook-key", 32);
  const cipher = routineCipher(key);
  const httpFetch = options?.httpFetch ?? fetch;
  const graphBaseUrl = (options?.apiUrl ?? MICROSOFT_GRAPH_API_URL).replace(/\/+$/u, "");
  const filePath = path.join(stateDir, "openbot-outlook.json");
  const lock = Semaphore.makeUnsafe(1);

  const nowMs = (): Effect.Effect<number> =>
    options?.now ? Effect.sync(options.now) : Clock.currentTimeMillis;

  const encryptString = (value: string): string => cipher.encrypt(value).toString("base64");
  const decryptString = (value: string): string | null => {
    try {
      return cipher.decrypt(Buffer.from(value, "base64"));
    } catch {
      return null;
    }
  };

  let stored: StoredOutlookFile = defaultFile();
  if (yield* fs.exists(filePath)) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) stored = parseStoredFile(raw, yield* nowMs());
  }
  if (stored.oauth.encryptedClientSecret) {
    const clientSecret = decryptString(stored.oauth.encryptedClientSecret);
    if (clientSecret) registerSecretValue(clientSecret);
  }
  for (const account of stored.accounts) {
    const access = decryptString(account.encryptedAccessToken);
    if (access) registerSecretValue(access);
    if (account.encryptedRefreshToken) {
      const refresh = decryptString(account.encryptedRefreshToken);
      if (refresh) registerSecretValue(refresh);
    }
  }

  const pendingOAuth = new Map<string, PendingOAuthSession>();
  const pendingConfirmations = new Map<string, PendingSendEntry>();

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      for (const entry of pendingConfirmations.values()) {
        yield* Deferred.fail(entry.deferred, refused("Outlook service is shutting down.")).pipe(
          Effect.ignore,
        );
      }
      pendingConfirmations.clear();
      pendingOAuth.clear();
    }),
  );

  const resolveMicrosoftClientId = Effect.fn("OpenBot.outlookClientId")(function* () {
    if (stored.oauth.clientId && stored.oauth.clientId.trim().length > 0) {
      return stored.oauth.clientId.trim();
    }
    const envClientId = yield* Config.option(Config.String("OPENBOT_MICROSOFT_CLIENT_ID")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const trimmed = Option.getOrElse(envClientId, () => "").trim();
    return trimmed || DEFAULT_MICROSOFT_CLIENT_ID;
  });

  const persist = Effect.fn("OpenBot.outlookPersist")(function* () {
    yield* fs
      .makeDirectory(path.dirname(filePath), { recursive: true })
      .pipe(Effect.mapError(() => failed("Could not create Outlook state directory.")));
    yield* writeFileStringAtomically({
      filePath,
      contents: encodeUnknownJson(stored),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(() => failed("Could not save Outlook state.")),
    );
  });

  const pruneExpiredOAuth = (now: number): void => {
    for (const [state, session] of pendingOAuth) {
      if (session.expiresAt <= now) pendingOAuth.delete(state);
    }
  };

  const toPublicAccount = (account: StoredOutlookAccount): OpenBotOutlookAccount => ({
    id: account.id,
    email: account.email,
    displayName: account.displayName,
    apps: [...account.apps],
    scopes: [...account.scopes],
    connectedAt: account.connectedAt,
    expiresAt: account.expiresAt,
    hasRefreshToken: account.encryptedRefreshToken !== null,
    status: account.status,
    lastError: account.lastError,
    ...(account.allowedAgentIds !== undefined
      ? { allowedAgentIds: [...account.allowedAgentIds] }
      : {}),
  });

  const snapshot = (): OpenBotOutlookSnapshot => ({
    accounts: stored.accounts.map(toPublicAccount),
    oauthConfig: {
      clientId: stored.oauth.clientId,
      hasClientSecret: stored.oauth.encryptedClientSecret !== null,
      redirectUri: stored.oauth.redirectUri,
      tenantId: stored.oauth.tenantId,
    },
    pendingOAuthCount: pendingOAuth.size,
    pendingSendConfirmations: Array.from(
      pendingConfirmations.values(),
      (entry) => entry.confirmation,
    ),
  });

  const oauthEndpoints = () => {
    const tenant = encodeURIComponent(stored.oauth.tenantId || DEFAULT_MICROSOFT_TENANT);
    return {
      authorize: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
      token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    };
  };

  const refreshAccountTokenLocked = Effect.fn("OpenBot.outlookRefreshAccountTokenLocked")(
    function* (
      account: StoredOutlookAccount,
      refreshOptions?: { readonly force?: boolean; readonly failedToken?: string },
    ): Effect.fn.Return<string, OpenBotChannelError> {
      const latest = stored.accounts.find((entry) => entry.id === account.id) ?? account;
      const nowBefore = yield* nowMs();
      const latestExpiresMs = latest.expiresAt ? Date.parse(latest.expiresAt) : Number.NaN;
      const latestDecrypted = decryptString(latest.encryptedAccessToken);
      if (latestDecrypted && latest.status === "connected") {
        if (refreshOptions?.force) {
          if (refreshOptions.failedToken && latestDecrypted !== refreshOptions.failedToken) {
            return latestDecrypted;
          }
        } else if (!Number.isFinite(latestExpiresMs) || latestExpiresMs > nowBefore + 60_000) {
          return latestDecrypted;
        }
      }
      if (!latest.encryptedRefreshToken) {
        latest.status = "expired";
        latest.lastError = "No refresh token available. Please sign in to Outlook again.";
        yield* persist().pipe(Effect.ignore);
        changed();
        return yield* refused(latest.lastError);
      }
      const clientId = yield* resolveMicrosoftClientId();
      const refreshToken = decryptString(latest.encryptedRefreshToken);
      if (!refreshToken) {
        latest.status = "expired";
        latest.lastError =
          "Could not decrypt Microsoft OAuth refresh token. Please sign in to Outlook again.";
        yield* persist().pipe(Effect.ignore);
        changed();
        return yield* refused(latest.lastError);
      }
      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        scope: latest.scopes.join(" ") || OUTLOOK_APP_SCOPES.mail.join(" "),
      });
      if (stored.oauth.encryptedClientSecret) {
        const clientSecret = decryptString(stored.oauth.encryptedClientSecret);
        if (!clientSecret) {
          return yield* failed("Could not decrypt Microsoft OAuth client secret.");
        }
        body.set("client_secret", clientSecret);
      }
      const response = yield* Effect.tryPromise({
        try: () =>
          httpFetch(oauthEndpoints().token, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: body.toString(),
          }),
        catch: () => failed("Could not reach Microsoft OAuth token endpoint."),
      });
      if (!response.ok) {
        latest.status = "expired";
        latest.lastError = `Microsoft token refresh failed (HTTP ${response.status}).`;
        yield* persist().pipe(Effect.ignore);
        changed();
        return yield* refused(latest.lastError);
      }
      const tokenPayload = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => failed("Invalid Microsoft OAuth token response."),
      })) as Record<string, unknown>;
      if (typeof tokenPayload.access_token !== "string" || !tokenPayload.access_token) {
        return yield* failed("Microsoft OAuth refresh did not return an access token.");
      }
      const now = yield* nowMs();
      registerSecretValue(tokenPayload.access_token);
      latest.encryptedAccessToken = encryptString(tokenPayload.access_token);
      if (typeof tokenPayload.refresh_token === "string" && tokenPayload.refresh_token) {
        registerSecretValue(tokenPayload.refresh_token);
        latest.encryptedRefreshToken = encryptString(tokenPayload.refresh_token);
      }
      if (typeof tokenPayload.scope === "string" && tokenPayload.scope.trim().length > 0) {
        const grantedScopes = tokenPayload.scope.split(/\s+/u).filter((s) => s.length > 0);
        if (grantedScopes.length > 0) {
          latest.scopes = [...new Set([...latest.scopes, ...grantedScopes])];
        }
      }
      if (typeof tokenPayload.expires_in === "number" && Number.isFinite(tokenPayload.expires_in)) {
        latest.expiresAt = isoFromMs(now + tokenPayload.expires_in * 1_000);
      }
      latest.status = "connected";
      latest.lastError = null;
      yield* persist();
      changed();
      return tokenPayload.access_token;
    },
  );

  const refreshAccountToken = Effect.fn("OpenBot.outlookRefreshAccountToken")(function* (
    account: StoredOutlookAccount,
    refreshOptions?: { readonly force?: boolean; readonly failedToken?: string },
  ): Effect.fn.Return<string, OpenBotChannelError> {
    return yield* lock.withPermit(refreshAccountTokenLocked(account, refreshOptions));
  });

  const accountAllowsAgent = (account: StoredOutlookAccount, agentId?: string): boolean => {
    if (!agentId) return true;
    if (!account.allowedAgentIds || account.allowedAgentIds.length === 0) return true;
    return account.allowedAgentIds.includes(agentId);
  };

  const resolveAccountAndToken = Effect.fn("OpenBot.outlookResolveToken")(function* (
    app: OpenBotOutlookApp,
    accountId?: string,
    agentId?: string,
  ): Effect.fn.Return<
    { readonly account: StoredOutlookAccount; readonly token: string },
    OpenBotChannelError
  > {
    const account = accountId
      ? stored.accounts.find((entry) => entry.id === accountId)
      : (stored.accounts.find(
          (entry) =>
            entry.apps.includes(app) &&
            entry.status === "connected" &&
            accountAllowsAgent(entry, agentId),
        ) ??
        stored.accounts.find(
          (entry) => entry.apps.includes(app) && accountAllowsAgent(entry, agentId),
        ));
    if (!account) {
      return yield* notFound(
        accountId
          ? `Outlook account ${accountId} not found.`
          : `No connected Outlook ${app} account.`,
      );
    }
    if (!accountAllowsAgent(account, agentId)) {
      return yield* refused(
        `Agent "${agentId}" is not allowed to access Outlook account ${account.email}.`,
      );
    }
    if (!account.apps.includes(app)) {
      return yield* refused(`Outlook account ${account.email} is not connected for ${app}.`);
    }
    const now = yield* nowMs();
    const expiresMs = account.expiresAt ? Date.parse(account.expiresAt) : Number.NaN;
    if (
      account.status === "expired" ||
      (Number.isFinite(expiresMs) && expiresMs <= now + 60_000 && account.encryptedRefreshToken)
    ) {
      const token = yield* refreshAccountToken(account);
      return { account, token };
    }
    const decrypted = decryptString(account.encryptedAccessToken);
    if (decrypted) {
      return { account, token: decrypted };
    }
    if (account.encryptedRefreshToken) {
      const token = yield* refreshAccountToken(account, { force: true });
      return { account, token };
    }
    account.status = "expired";
    account.lastError = "Could not decrypt Outlook access token. Please sign in to Outlook again.";
    yield* persist().pipe(Effect.ignore);
    changed();
    return yield* refused(account.lastError);
  });

  const graphRequest = Effect.fn("OpenBot.outlookGraphRequest")(function* (
    account: StoredOutlookAccount,
    initialToken: string,
    graphPath: string,
    init: {
      readonly method: "GET" | "POST" | "PATCH" | "DELETE";
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
    },
  ): Effect.fn.Return<unknown, OpenBotChannelError> {
    const runWithToken = (token: string) =>
      Effect.tryPromise({
        try: (signal) =>
          httpFetch(`${graphBaseUrl}${graphPath}`, {
            method: init.method,
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(GRAPH_TIMEOUT_MS)]),
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json",
              ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
              ...init.headers,
            },
            ...(init.body !== undefined ? { body: encodeUnknownJson(init.body) } : {}),
          }),
        catch: (cause) =>
          cause instanceof Error && cause.name === "TimeoutError"
            ? failed("Microsoft Graph request timed out.")
            : failed("Could not reach Microsoft Graph API."),
      });

    let response = yield* runWithToken(initialToken);
    if (response.status === 401 && account.encryptedRefreshToken) {
      const refreshed = yield* refreshAccountToken(account, {
        force: true,
        failedToken: initialToken,
      });
      response = yield* runWithToken(refreshed);
    }
    if (response.status === 204 || response.status === 202) return null;
    const read = yield* Effect.tryPromise({
      try: () => readResponseTextWithin(response, GRAPH_BODY_LIMIT),
      catch: () => failed("Could not read Microsoft Graph response."),
    });
    if (!read.ok) {
      return yield* refused(
        read.reason === "too-large"
          ? "Microsoft Graph returned a response larger than 4 MB."
          : "Could not read Microsoft Graph response.",
      );
    }
    const text = read.text;
    if (!response.ok) {
      return yield* refused(
        `Microsoft Graph returned HTTP ${response.status}: ${text.slice(0, 300)}`,
      );
    }
    if (!text.trim()) return null;
    return yield* Effect.try({
      try: () => decodeUnknownJson(text),
      catch: () => text,
    }).pipe(Effect.orElseSucceed(() => text));
  });

  const executeGraphTool = Effect.fn("OpenBot.outlookExecuteTool")(function* (input: {
    readonly app: OpenBotOutlookApp;
    readonly tool: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly accountId?: string | undefined;
    readonly agentId?: string | undefined;
  }): Effect.fn.Return<
    { readonly text: string; readonly isError: boolean; readonly data?: unknown },
    OpenBotChannelError
  > {
    const { account, token } = yield* resolveAccountAndToken(
      input.app,
      input.accountId,
      input.agentId,
    );
    const args = input.args;

    if (input.app === "mail") {
      switch (input.tool) {
        case "list_folders": {
          const top =
            typeof args.top === "number" && Number.isInteger(args.top)
              ? Math.min(100, Math.max(1, args.top))
              : 50;
          const data = yield* graphRequest(
            account,
            token,
            `/me/mailFolders?$top=${top}&$select=id,displayName,totalItemCount,unreadItemCount,parentFolderId`,
            { method: "GET" },
          );
          return { text: encodeUnknownJson(data), isError: false, data };
        }
        case "list_messages": {
          const top =
            typeof args.top === "number" && Number.isInteger(args.top)
              ? Math.min(50, Math.max(1, args.top))
              : 20;
          const skip =
            typeof args.skip === "number" && Number.isInteger(args.skip) && args.skip > 0
              ? Math.min(500, args.skip)
              : 0;
          const folder =
            typeof args.folder === "string" && args.folder.trim()
              ? encodeURIComponent(args.folder.trim())
              : "inbox";
          const unreadOnly = args.unreadOnly === true;
          const from = typeof args.from === "string" && args.from.trim() ? args.from.trim() : null;
          const filters: string[] = [];
          if (unreadOnly) filters.push("isRead eq false");
          if (from) {
            const escaped = from.replaceAll("'", "''");
            filters.push(`from/emailAddress/address eq '${escaped}'`);
          }
          if (typeof args.after === "string" && args.after.trim()) {
            const after = yield* validateIsoDateTime(args.after, "after", "start");
            filters.push(`receivedDateTime ge ${after}`);
          }
          if (typeof args.before === "string" && args.before.trim()) {
            const before = yield* validateIsoDateTime(args.before, "before", "end");
            filters.push(`receivedDateTime le ${before}`);
          }
          const params = new URLSearchParams({
            $top: String(top),
            $select: MESSAGE_SUMMARY_SELECT,
          });
          if (!unreadOnly && !from) {
            params.set("$orderby", "receivedDateTime desc");
          }
          if (skip > 0) params.set("$skip", String(skip));
          if (filters.length > 0) params.set("$filter", filters.join(" and "));
          const data = yield* graphRequest(
            account,
            token,
            `/me/mailFolders/${folder}/messages?${params.toString()}`,
            { method: "GET" },
          );
          return { text: encodeUnknownJson(data), isError: false, data };
        }
        case "search_messages": {
          const rawQuery = typeof args.query === "string" ? args.query.trim() : "";
          const query = rawQuery.replace(/["\\]/gu, " ").trim();
          if (!query) return yield* refused("query is required.");
          const top =
            typeof args.top === "number" && Number.isInteger(args.top)
              ? Math.min(50, Math.max(1, args.top))
              : 20;
          const params = new URLSearchParams({
            $search: `"${query}"`,
            $top: String(top),
            $select: MESSAGE_SUMMARY_SELECT,
          });
          const data = yield* graphRequest(account, token, `/me/messages?${params.toString()}`, {
            method: "GET",
            headers: { ConsistencyLevel: "eventual" },
          });
          return { text: encodeUnknownJson(data), isError: false, data };
        }
        case "get_message": {
          const messageId = yield* safeSegment(args.messageId, "messageId");
          const data = yield* graphRequest(
            account,
            token,
            `/me/messages/${encodeURIComponent(messageId)}?$select=${MESSAGE_SUMMARY_SELECT},sender,sentDateTime,webLink,body,bccRecipients,replyTo&$expand=attachments($select=id,name,contentType,size,isInline)`,
            { method: "GET" },
          );
          if (isRecord(data)) {
            const textBody = formatGraphBodyToText(data);
            if (textBody !== null) {
              data.bodyText = textBody;
              if (isRecord(data.body)) {
                data.body = { ...data.body, content: textBody, contentType: "text" };
              }
            }
          }
          return { text: encodeUnknownJson(data), isError: false, data };
        }
        case "get_conversation": {
          const conversationId = yield* safeSegment(args.conversationId, "conversationId");
          const top =
            typeof args.top === "number" && Number.isInteger(args.top)
              ? Math.min(25, Math.max(1, args.top))
              : 20;
          const escaped = conversationId.replaceAll("'", "''");
          const params = new URLSearchParams({
            $filter: `conversationId eq '${escaped}'`,
            $top: String(top),
            $select: `${MESSAGE_SUMMARY_SELECT},body`,
          });
          const data = yield* graphRequest(account, token, `/me/messages?${params.toString()}`, {
            method: "GET",
          });
          if (isRecord(data) && Array.isArray(data.value)) {
            const formatted = data.value
              .map((entry) => {
                if (!isRecord(entry)) return entry;
                const textBody = formatGraphBodyToText(entry);
                return textBody !== null
                  ? {
                      ...entry,
                      bodyText: textBody,
                      body: isRecord(entry.body)
                        ? { ...entry.body, content: textBody, contentType: "text" }
                        : { contentType: "text", content: textBody },
                    }
                  : entry;
              })
              .sort((a, b) => {
                const aTime =
                  isRecord(a) && typeof a.receivedDateTime === "string" ? a.receivedDateTime : "";
                const bTime =
                  isRecord(b) && typeof b.receivedDateTime === "string" ? b.receivedDateTime : "";
                return aTime.localeCompare(bTime);
              });
            data.value = formatted;
          }
          return { text: encodeUnknownJson(data), isError: false, data };
        }
        case "list_drafts": {
          const top =
            typeof args.top === "number" && Number.isInteger(args.top)
              ? Math.min(50, Math.max(1, args.top))
              : 20;
          const data = yield* graphRequest(
            account,
            token,
            `/me/mailFolders/drafts/messages?$top=${top}&$select=${MESSAGE_SUMMARY_SELECT}`,
            { method: "GET" },
          );
          return { text: encodeUnknownJson(data), isError: false, data };
        }
        case "create_draft": {
          const bodyType = args.bodyType === "html" ? "HTML" : "Text";
          const patch: Record<string, unknown> = {};
          if (typeof args.subject === "string") patch.subject = args.subject;
          if (typeof args.body === "string") {
            patch.body = { contentType: bodyType, content: args.body };
          }
          const to = formatRecipientList(args.to);
          const cc = formatRecipientList(args.cc);
          const bcc = formatRecipientList(args.bcc);
          if (to.length > 0) patch.toRecipients = to;
          if (cc.length > 0) patch.ccRecipients = cc;
          if (bcc.length > 0) patch.bccRecipients = bcc;

          if (typeof args.replyToMessageId === "string" && args.replyToMessageId.trim()) {
            const targetId = yield* safeSegment(args.replyToMessageId, "replyToMessageId");
            const actionName = args.replyAll === true ? "createReplyAll" : "createReply";
            const created = yield* graphRequest(
              account,
              token,
              `/me/messages/${encodeURIComponent(targetId)}/${actionName}`,
              { method: "POST", body: {} },
            );
            const draftId = isRecord(created) && typeof created.id === "string" ? created.id : null;
            if (draftId && Object.keys(patch).length > 0) {
              const updated = yield* graphRequest(
                account,
                token,
                `/me/messages/${encodeURIComponent(draftId)}`,
                { method: "PATCH", body: patch },
              );
              return { text: encodeUnknownJson(updated), isError: false, data: updated };
            }
            return { text: encodeUnknownJson(created), isError: false, data: created };
          }
          const created = yield* graphRequest(account, token, "/me/messages", {
            method: "POST",
            body: patch,
          });
          return { text: encodeUnknownJson(created), isError: false, data: created };
        }
        case "update_draft": {
          const draftId = yield* safeSegment(args.draftId, "draftId");
          const existing = yield* graphRequest(
            account,
            token,
            `/me/messages/${encodeURIComponent(draftId)}?$select=id,isDraft`,
            { method: "GET" },
          );
          if (!isRecord(existing) || existing.isDraft !== true) {
            return yield* refused("Only draft messages can be updated.");
          }
          const bodyType = args.bodyType === "html" ? "HTML" : "Text";
          const patch: Record<string, unknown> = {};
          if (typeof args.subject === "string") patch.subject = args.subject;
          if (typeof args.body === "string") {
            patch.body = { contentType: bodyType, content: args.body };
          }
          if (args.to !== undefined) patch.toRecipients = formatRecipientList(args.to);
          if (args.cc !== undefined) patch.ccRecipients = formatRecipientList(args.cc);
          if (args.bcc !== undefined) patch.bccRecipients = formatRecipientList(args.bcc);
          const updated = yield* graphRequest(
            account,
            token,
            `/me/messages/${encodeURIComponent(draftId)}`,
            { method: "PATCH", body: patch },
          );
          return { text: encodeUnknownJson(updated), isError: false, data: updated };
        }
        case "delete_draft": {
          const draftId = yield* safeSegment(args.draftId, "draftId");
          const existing = yield* graphRequest(
            account,
            token,
            `/me/messages/${encodeURIComponent(draftId)}?$select=id,isDraft`,
            { method: "GET" },
          );
          if (!isRecord(existing) || existing.isDraft !== true) {
            return yield* refused("Refused: cannot permanently delete non-draft messages.");
          }
          yield* graphRequest(account, token, `/me/messages/${encodeURIComponent(draftId)}`, {
            method: "DELETE",
          });
          const payload = { deleted: true, draftId };
          return { text: encodeUnknownJson(payload), isError: false, data: payload };
        }
        case "move_message": {
          const messageId = yield* safeSegment(args.messageId, "messageId");
          const destinationFolder = yield* safeSegment(args.destinationFolder, "destinationFolder");
          const moved = yield* graphRequest(
            account,
            token,
            `/me/messages/${encodeURIComponent(messageId)}/move`,
            { method: "POST", body: { destinationId: destinationFolder } },
          );
          return { text: encodeUnknownJson(moved), isError: false, data: moved };
        }
        case "update_message": {
          const messageId = yield* safeSegment(args.messageId, "messageId");
          const patch: Record<string, unknown> = {};
          if (typeof args.isRead === "boolean") patch.isRead = args.isRead;
          if (
            args.flagStatus === "notFlagged" ||
            args.flagStatus === "flagged" ||
            args.flagStatus === "complete"
          ) {
            patch.flag = { flagStatus: args.flagStatus };
          }
          if (Array.isArray(args.categories)) {
            patch.categories = args.categories.filter((c): c is string => typeof c === "string");
          }
          const updated = yield* graphRequest(
            account,
            token,
            `/me/messages/${encodeURIComponent(messageId)}`,
            { method: "PATCH", body: patch },
          );
          return { text: encodeUnknownJson(updated), isError: false, data: updated };
        }
        default:
          return yield* refused(`Unknown Outlook Mail tool: ${input.tool}`);
      }
    }

    // Calendar operations
    switch (input.tool) {
      case "list_calendars": {
        const top =
          typeof args.top === "number" && Number.isInteger(args.top)
            ? Math.min(50, Math.max(1, args.top))
            : 50;
        const data = yield* graphRequest(account, token, `/me/calendars?$top=${top}`, {
          method: "GET",
        });
        return { text: encodeUnknownJson(data), isError: false, data };
      }
      case "list_events": {
        const startDateTime =
          typeof args.startDateTime === "string" ? args.startDateTime.trim() : "";
        const endDateTime = typeof args.endDateTime === "string" ? args.endDateTime.trim() : "";
        if (!startDateTime || !endDateTime) {
          return yield* refused("startDateTime and endDateTime are required.");
        }
        const top =
          typeof args.top === "number" && Number.isInteger(args.top)
            ? Math.min(100, Math.max(1, args.top))
            : 50;
        const params = new URLSearchParams({
          startDateTime,
          endDateTime,
          $top: String(top),
        });
        const prefix =
          typeof args.calendarId === "string" && args.calendarId.trim()
            ? `/me/calendars/${encodeURIComponent(args.calendarId.trim())}`
            : "/me";
        const headers = timeZoneHeader(args.timeZone);
        const data = yield* graphRequest(
          account,
          token,
          `${prefix}/calendarView?${params.toString()}`,
          { method: "GET", ...(headers ? { headers } : {}) },
        );
        return { text: encodeUnknownJson(data), isError: false, data };
      }
      case "get_event": {
        const eventId = yield* safeSegment(args.eventId, "eventId");
        const prefix =
          typeof args.calendarId === "string" && args.calendarId.trim()
            ? `/me/calendars/${encodeURIComponent(args.calendarId.trim())}`
            : "/me";
        const headers = timeZoneHeader(args.timeZone);
        const data = yield* graphRequest(
          account,
          token,
          `${prefix}/events/${encodeURIComponent(eventId)}`,
          { method: "GET", ...(headers ? { headers } : {}) },
        );
        if (isRecord(data)) {
          const textBody = formatGraphBodyToText(data);
          if (textBody !== null && isRecord(data.body)) {
            data.body = { ...data.body, content: textBody, contentType: "text" };
          }
        }
        return { text: encodeUnknownJson(data), isError: false, data };
      }
      case "create_event": {
        const subject = typeof args.subject === "string" ? args.subject.trim() : "";
        const startDateTime =
          typeof args.startDateTime === "string" ? args.startDateTime.trim() : "";
        const endDateTime = typeof args.endDateTime === "string" ? args.endDateTime.trim() : "";
        if (!subject || !startDateTime || !endDateTime) {
          return yield* refused("subject, startDateTime, and endDateTime are required.");
        }
        const timeZone =
          typeof args.timeZone === "string" && args.timeZone.trim() ? args.timeZone.trim() : "UTC";
        const payload: Record<string, unknown> = {
          subject,
          start: { dateTime: startDateTime, timeZone },
          end: { dateTime: endDateTime, timeZone },
        };
        if (typeof args.body === "string") {
          payload.body = {
            contentType: args.bodyType === "html" ? "HTML" : "Text",
            content: args.body,
          };
        }
        if (typeof args.location === "string") {
          payload.location = { displayName: args.location };
        }
        if (Array.isArray(args.attendees)) {
          payload.attendees = formatAttendeeList(args.attendees);
        }
        if (typeof args.isAllDay === "boolean") payload.isAllDay = args.isAllDay;
        if (typeof args.isOnlineMeeting === "boolean") {
          payload.isOnlineMeeting = args.isOnlineMeeting;
        }
        const prefix =
          typeof args.calendarId === "string" && args.calendarId.trim()
            ? `/me/calendars/${encodeURIComponent(args.calendarId.trim())}`
            : "/me";
        const created = yield* graphRequest(account, token, `${prefix}/events`, {
          method: "POST",
          body: payload,
        });
        return { text: encodeUnknownJson(created), isError: false, data: created };
      }
      case "update_event": {
        const eventId = yield* safeSegment(args.eventId, "eventId");
        const timeZone =
          typeof args.timeZone === "string" && args.timeZone.trim() ? args.timeZone.trim() : "UTC";
        const payload: Record<string, unknown> = {};
        if (typeof args.subject === "string") payload.subject = args.subject;
        if (typeof args.startDateTime === "string") {
          payload.start = { dateTime: args.startDateTime, timeZone };
        }
        if (typeof args.endDateTime === "string") {
          payload.end = { dateTime: args.endDateTime, timeZone };
        }
        if (typeof args.body === "string") {
          payload.body = {
            contentType: args.bodyType === "html" ? "HTML" : "Text",
            content: args.body,
          };
        }
        if (typeof args.location === "string") {
          payload.location = { displayName: args.location };
        }
        if (Array.isArray(args.attendees)) {
          payload.attendees = formatAttendeeList(args.attendees);
        }
        if (typeof args.isAllDay === "boolean") payload.isAllDay = args.isAllDay;
        if (typeof args.isOnlineMeeting === "boolean") {
          payload.isOnlineMeeting = args.isOnlineMeeting;
        }
        const prefix =
          typeof args.calendarId === "string" && args.calendarId.trim()
            ? `/me/calendars/${encodeURIComponent(args.calendarId.trim())}`
            : "/me";
        const updated = yield* graphRequest(
          account,
          token,
          `${prefix}/events/${encodeURIComponent(eventId)}`,
          { method: "PATCH", body: payload },
        );
        return { text: encodeUnknownJson(updated), isError: false, data: updated };
      }
      case "delete_event": {
        const eventId = yield* safeSegment(args.eventId, "eventId");
        const prefix =
          typeof args.calendarId === "string" && args.calendarId.trim()
            ? `/me/calendars/${encodeURIComponent(args.calendarId.trim())}`
            : "/me";
        yield* graphRequest(account, token, `${prefix}/events/${encodeURIComponent(eventId)}`, {
          method: "DELETE",
        });
        const payload = { deleted: true, eventId };
        return { text: encodeUnknownJson(payload), isError: false, data: payload };
      }
      case "respond_to_event": {
        const eventId = yield* safeSegment(args.eventId, "eventId");
        const actionName =
          args.action === "accept" ||
          args.action === "tentativelyAccept" ||
          args.action === "decline"
            ? args.action
            : null;
        if (!actionName) {
          return yield* refused("action must be accept, tentativelyAccept, or decline.");
        }
        const body: Record<string, unknown> = {
          sendResponse: args.sendResponse !== false,
          ...(typeof args.comment === "string" ? { comment: args.comment } : {}),
        };
        yield* graphRequest(
          account,
          token,
          `/me/events/${encodeURIComponent(eventId)}/${actionName}`,
          { method: "POST", body },
        );
        const payload = { responded: true, eventId, action: actionName };
        return { text: encodeUnknownJson(payload), isError: false, data: payload };
      }
      case "find_free_busy": {
        const schedules = Array.isArray(args.schedules)
          ? args.schedules.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          : [];
        const startDateTime =
          typeof args.startDateTime === "string" ? args.startDateTime.trim() : "";
        const endDateTime = typeof args.endDateTime === "string" ? args.endDateTime.trim() : "";
        if (schedules.length === 0 || !startDateTime || !endDateTime) {
          return yield* refused("schedules, startDateTime, and endDateTime are required.");
        }
        const timeZone =
          typeof args.timeZone === "string" && args.timeZone.trim() ? args.timeZone.trim() : "UTC";
        const interval =
          typeof args.availabilityViewInterval === "number" &&
          Number.isInteger(args.availabilityViewInterval)
            ? Math.min(1440, Math.max(5, args.availabilityViewInterval))
            : 30;
        const headers = timeZoneHeader(timeZone);
        const data = yield* graphRequest(account, token, "/me/calendar/getSchedule", {
          method: "POST",
          ...(headers ? { headers } : {}),
          body: {
            schedules,
            startTime: { dateTime: startDateTime, timeZone },
            endTime: { dateTime: endDateTime, timeZone },
            availabilityViewInterval: interval,
          },
        });
        return { text: encodeUnknownJson(data), isError: false, data };
      }
      default:
        return yield* refused(`Unknown Outlook Calendar tool: ${input.tool}`);
    }
  });

  const requestSendDraftApproval = Effect.fn("OpenBot.outlookRequestSendDraftApproval")(
    function* (input: {
      readonly agentId: string;
      readonly draftId: string;
      readonly accountId?: string | undefined;
      readonly timeoutMs?: number | undefined;
    }): Effect.fn.Return<
      { readonly sent: boolean; readonly draftId: string; readonly conversationId: string },
      OpenBotChannelError
    > {
      const draftId = yield* safeSegment(input.draftId, "draftId");
      const { account, token } = yield* resolveAccountAndToken(
        "mail",
        input.accountId,
        input.agentId,
      );
      const draft = yield* graphRequest(
        account,
        token,
        `/me/messages/${encodeURIComponent(draftId)}?$select=id,changeKey,conversationId,isDraft,subject,from,toRecipients,ccRecipients,bccRecipients,body,bodyPreview&$expand=attachments($select=name,isInline)`,
        { method: "GET" },
      );
      if (!isRecord(draft) || draft.isDraft !== true) {
        return yield* refused("The target Outlook message is not a draft.");
      }
      const changeKey =
        typeof draft.changeKey === "string" && draft.changeKey.trim().length > 0
          ? draft.changeKey
          : null;
      if (!changeKey) {
        return yield* refused("The target Outlook draft is missing a changeKey.");
      }
      const conversationId = typeof draft.conversationId === "string" ? draft.conversationId : "";
      const rawBody =
        isRecord(draft.body) && typeof draft.body.content === "string"
          ? draft.body.content
          : typeof draft.bodyPreview === "string"
            ? draft.bodyPreview
            : "";
      const contentType =
        isRecord(draft.body) && typeof draft.body.contentType === "string"
          ? draft.body.contentType.toLowerCase()
          : "";
      const fullBody = (
        contentType === "html" ? htmlToText(rawBody) : rawBody.replace(/\r\n/gu, "\n")
      ).trim();
      const body = fullBody.slice(0, PREVIEW_BODY_LIMIT);
      const bodyCut = fullBody.length > PREVIEW_BODY_LIMIT;
      const attachments = Array.isArray(draft.attachments)
        ? draft.attachments.flatMap((item) => {
            if (!isRecord(item) || item.isInline === true) return [];
            const name = typeof item.name === "string" ? item.name.trim() : "";
            return name ? [name] : [];
          })
        : [];

      const id = yield* random.uuidV4();
      const now = yield* nowMs();
      const confirmation: OpenBotOutlookPendingSendConfirmation = {
        id,
        agentId: input.agentId,
        accountId: account.id,
        draftId,
        to: readEmailAddressList(draft.toRecipients),
        cc: readEmailAddressList(draft.ccRecipients),
        bcc: readEmailAddressList(draft.bccRecipients),
        subject: typeof draft.subject === "string" ? draft.subject : "",
        bodyPreview: typeof draft.bodyPreview === "string" ? draft.bodyPreview : body.slice(0, 200),
        body,
        bodyCut,
        attachments,
        changeKey,
        conversationId,
        createdAt: isoFromMs(now),
      };
      const deferred = yield* Deferred.make<"send" | "cancel", OpenBotChannelError>();
      pendingConfirmations.set(id, { confirmation, deferred });
      changed();
      const decision = yield* Deferred.await(deferred).pipe(
        Effect.timeoutOption(
          Duration.millis(input.timeoutMs ?? DEFAULT_SEND_CONFIRMATION_TIMEOUT_MS),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(refused("Outlook send approval timed out.")),
            onSome: Effect.succeed,
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (pendingConfirmations.delete(id)) changed();
          }),
        ),
      );
      if (decision !== "send") {
        return { sent: false, draftId, conversationId };
      }
      const latest = yield* resolveAccountAndToken("mail", account.id, input.agentId);
      const current = yield* graphRequest(
        latest.account,
        latest.token,
        `/me/messages/${encodeURIComponent(draftId)}?$select=id,changeKey,isDraft`,
        { method: "GET" },
      );
      if (
        !isRecord(current) ||
        current.isDraft !== true ||
        typeof current.changeKey !== "string" ||
        current.changeKey !== changeKey
      ) {
        return yield* refused("The draft changed after you saw it, so OpenBot did not send it.");
      }
      yield* graphRequest(
        latest.account,
        latest.token,
        `/me/messages/${encodeURIComponent(draftId)}/send`,
        { method: "POST" },
      );
      return { sent: true, draftId, conversationId };
    },
  );

  const handleOAuthCallback = Effect.fn("OpenBot.outlookHandleOAuthCallback")(function* (input: {
    readonly code: string;
    readonly state: string;
    readonly redirectUri?: string | undefined;
  }): Effect.fn.Return<OpenBotOutlookSnapshot, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const now = yield* nowMs();
        pruneExpiredOAuth(now);
        const session = pendingOAuth.get(input.state);
        if (!session) {
          return yield* refused("Outlook OAuth session expired or is invalid.");
        }
        pendingOAuth.delete(input.state);

        const clientId = yield* resolveMicrosoftClientId();
        const redirectUri = input.redirectUri ?? session.redirectUri;
        const body = new URLSearchParams({
          client_id: clientId,
          grant_type: "authorization_code",
          code: input.code,
          redirect_uri: redirectUri,
          code_verifier: session.codeVerifier,
          scope: session.scopes.join(" "),
        });
        if (stored.oauth.encryptedClientSecret) {
          const clientSecret = decryptString(stored.oauth.encryptedClientSecret);
          if (!clientSecret) {
            return yield* failed("Could not decrypt Microsoft OAuth client secret.");
          }
          body.set("client_secret", clientSecret);
        }

        const tokenRes = yield* Effect.tryPromise({
          try: () =>
            httpFetch(oauthEndpoints().token, {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: body.toString(),
            }),
          catch: () => failed("Could not exchange Microsoft OAuth code for token."),
        });
        if (!tokenRes.ok) {
          return yield* refused(`Microsoft OAuth token exchange failed (HTTP ${tokenRes.status}).`);
        }
        const tokenData = (yield* Effect.tryPromise({
          try: () => tokenRes.json(),
          catch: () => failed("Invalid Microsoft OAuth token response."),
        })) as Record<string, unknown>;
        if (typeof tokenData.access_token !== "string" || !tokenData.access_token) {
          return yield* failed("Microsoft OAuth did not return an access token.");
        }

        const meRes = yield* Effect.tryPromise({
          try: () =>
            httpFetch(`${graphBaseUrl}/me?$select=id,mail,userPrincipalName,displayName`, {
              headers: { Authorization: `Bearer ${tokenData.access_token}` },
            }),
          catch: () => failed("Could not load Microsoft account profile."),
        });
        const me = meRes.ok
          ? ((yield* Effect.tryPromise({
              try: () => meRes.json(),
              catch: () => failed("Could not decode Microsoft profile."),
            }).pipe(Effect.orElseSucceed(() => ({})))) as Record<string, unknown>)
          : {};
        const resolvedEmail =
          (typeof me.mail === "string" && me.mail.trim()) ||
          (typeof me.userPrincipalName === "string" && me.userPrincipalName.trim()) ||
          null;
        const graphId = typeof me.id === "string" && me.id.trim() ? me.id.trim() : null;
        const email =
          resolvedEmail ??
          (graphId
            ? `outlook-${graphId}@unknown.invalid`
            : `outlook-${(yield* random.uuidV4()).slice(0, 8)}@unknown.invalid`);
        const displayName = typeof me.displayName === "string" ? me.displayName : null;

        const existingIndex =
          resolvedEmail !== null || graphId !== null
            ? stored.accounts.findIndex(
                (account) => account.email.toLowerCase() === email.toLowerCase(),
              )
            : -1;
        const existing = existingIndex >= 0 ? stored.accounts[existingIndex] : undefined;
        const mergedApps = [
          ...new Set<OpenBotOutlookApp>([...(existing?.apps ?? []), ...session.apps]),
        ];
        const grantedScopes =
          typeof tokenData.scope === "string" && tokenData.scope.trim().length > 0
            ? tokenData.scope.split(/\s+/u).filter((s) => s.length > 0)
            : [...session.scopes];
        const mergedScopes = [...new Set([...(existing?.scopes ?? []), ...grantedScopes])];
        registerSecretValue(tokenData.access_token);
        if (typeof tokenData.refresh_token === "string" && tokenData.refresh_token) {
          registerSecretValue(tokenData.refresh_token);
        }
        const expiresAt =
          typeof tokenData.expires_in === "number" && Number.isFinite(tokenData.expires_in)
            ? isoFromMs(now + tokenData.expires_in * 1_000)
            : null;
        const nextAccount: StoredOutlookAccount = {
          id: existing?.id ?? (yield* random.uuidV4()),
          email,
          displayName,
          apps: mergedApps,
          scopes: mergedScopes,
          connectedAt: existing?.connectedAt ?? isoFromMs(now),
          expiresAt,
          encryptedAccessToken: encryptString(tokenData.access_token),
          encryptedRefreshToken:
            typeof tokenData.refresh_token === "string" && tokenData.refresh_token
              ? encryptString(tokenData.refresh_token)
              : (existing?.encryptedRefreshToken ?? null),
          status: "connected",
          lastError: null,
          ...(existing?.allowedAgentIds !== undefined
            ? { allowedAgentIds: [...existing.allowedAgentIds] }
            : {}),
        };
        if (existingIndex >= 0) {
          stored.accounts[existingIndex] = nextAccount;
        } else {
          stored.accounts.push(nextAccount);
        }
        yield* persist();
        changed();
        return snapshot();
      }),
    );
  });

  const action = Effect.fn("OpenBot.outlookAction")(function* (
    input: OpenBotOutlookAction,
  ): Effect.fn.Return<OpenBotOutlookResult, OpenBotChannelError> {
    if (input._tag === "callTool") {
      const outcome = yield* executeGraphTool({
        app: input.app,
        tool: input.tool,
        args: input.arguments ?? {},
        accountId: input.accountId,
      });
      return {
        _tag: "toolResult" as const,
        text: outcome.text,
        isError: outcome.isError,
        ...(outcome.data !== undefined ? { data: outcome.data } : {}),
      };
    }

    if (input._tag === "completeOAuth") {
      const snap = yield* handleOAuthCallback({
        code: input.code,
        state: input.state,
        redirectUri: input.redirectUri,
      });
      return { _tag: "snapshot" as const, snapshot: snap };
    }

    return yield* lock.withPermit(
      Effect.gen(function* () {
        const now = yield* nowMs();
        pruneExpiredOAuth(now);

        switch (input._tag) {
          case "setOAuthConfig": {
            stored.oauth.clientId = input.clientId?.trim() || null;
            if (input.clientSecret !== undefined) {
              const trimmed = input.clientSecret?.trim() || null;
              if (trimmed) registerSecretValue(trimmed);
              stored.oauth.encryptedClientSecret = trimmed ? encryptString(trimmed) : null;
            }
            if (input.redirectUri !== undefined) {
              stored.oauth.redirectUri = input.redirectUri?.trim() || null;
            }
            if (input.tenantId !== undefined) {
              stored.oauth.tenantId = input.tenantId?.trim() || DEFAULT_MICROSOFT_TENANT;
            }
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "startOAuth": {
            const apps =
              input.apps.length > 0 ? [...new Set(input.apps)] : (["mail"] as OpenBotOutlookApp[]);
            const scopes = [...new Set(apps.flatMap((app) => OUTLOOK_APP_SCOPES[app]))];
            const resolveDefaultOrigin = Effect.fn("BotOutlook.resolveDefaultOrigin")(function* () {
              if (options?.resolveOrigin) {
                const candidate = options.resolveOrigin();
                const resolved = Effect.isEffect(candidate) ? yield* candidate : candidate;
                const trimmed = resolved.trim().replace(/\/+$/u, "");
                if (trimmed.length > 0) return trimmed;
              }
              const envOpenBotOrigin = yield* Config.option(
                Config.String("OPENBOT_PUBLIC_ORIGIN"),
              ).pipe(Effect.orElseSucceed(() => Option.none<string>()));
              const envT3PublicUrl = yield* Config.option(Config.String("T3_PUBLIC_URL")).pipe(
                Effect.orElseSucceed(() => Option.none<string>()),
              );
              const envPublic = (
                Option.getOrElse(envOpenBotOrigin, () => "").trim() ||
                Option.getOrElse(envT3PublicUrl, () => "").trim()
              ).replace(/\/+$/u, "");
              if (envPublic.length > 0) return envPublic;
              if (Option.isSome(serverConfigOpt)) {
                const rawHost = serverConfigOpt.value.host?.trim();
                const host =
                  !rawHost || rawHost === "0.0.0.0" || rawHost === "::"
                    ? "localhost"
                    : rawHost.includes(":") && !rawHost.startsWith("[")
                      ? `[${rawHost}]`
                      : rawHost;
                return `http://${host}:${serverConfigOpt.value.port}`;
              }
              return `http://localhost:${ServerConfig.DEFAULT_PORT}`;
            });
            const redirectUri =
              input.redirectUri?.trim() ||
              stored.oauth.redirectUri ||
              `${yield* resolveDefaultOrigin()}${OPENBOT_OUTLOOK_OAUTH_CALLBACK_PATH}`;
            const clientId = yield* resolveMicrosoftClientId();
            const state = yield* random.uuidV4();
            const codeVerifier = `${yield* random.uuidV4()}${yield* random.uuidV4()}`;
            const codeChallenge = yield* base64UrlSha256(codeVerifier);
            pendingOAuth.set(state, {
              state,
              codeVerifier,
              redirectUri,
              apps,
              scopes,
              expiresAt: now + OAUTH_STATE_TTL_MS,
            });
            const params = new URLSearchParams({
              client_id: clientId,
              response_type: "code",
              redirect_uri: redirectUri,
              response_mode: "query",
              scope: scopes.join(" "),
              state,
              code_challenge: codeChallenge,
              code_challenge_method: "S256",
            });
            const authUrl = `${oauthEndpoints().authorize}?${params.toString()}`;
            changed();
            return {
              _tag: "oauthStarted" as const,
              authUrl,
              state,
              redirectUri,
              snapshot: snapshot(),
            };
          }
          case "connectToken": {
            const apps =
              input.apps.length > 0 ? [...new Set(input.apps)] : (["mail"] as OpenBotOutlookApp[]);
            const scopes =
              input.scopes && input.scopes.length > 0
                ? [...new Set(input.scopes)]
                : [...new Set(apps.flatMap((app) => OUTLOOK_APP_SCOPES[app]))];
            const existingIndex = stored.accounts.findIndex(
              (a) => a.email.toLowerCase() === input.email.toLowerCase(),
            );
            const existing = existingIndex >= 0 ? stored.accounts[existingIndex] : undefined;
            registerSecretValue(input.accessToken);
            if (input.refreshToken) {
              registerSecretValue(input.refreshToken);
            }
            const nextAccount: StoredOutlookAccount = {
              id: existing?.id ?? (yield* random.uuidV4()),
              email: input.email,
              displayName: input.displayName ?? existing?.displayName ?? null,
              apps: [...new Set<OpenBotOutlookApp>([...(existing?.apps ?? []), ...apps])],
              scopes: [...new Set([...(existing?.scopes ?? []), ...scopes])],
              connectedAt: existing?.connectedAt ?? isoFromMs(now),
              expiresAt: input.expiresAt ?? null,
              encryptedAccessToken: encryptString(input.accessToken),
              encryptedRefreshToken: input.refreshToken
                ? encryptString(input.refreshToken)
                : (existing?.encryptedRefreshToken ?? null),
              status: "connected",
              lastError: null,
              ...(existing?.allowedAgentIds !== undefined
                ? { allowedAgentIds: [...existing.allowedAgentIds] }
                : {}),
            };
            if (existingIndex >= 0) {
              stored.accounts[existingIndex] = nextAccount;
            } else {
              stored.accounts.push(nextAccount);
            }
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "disconnectAccount": {
            const next = stored.accounts.filter((a) => a.id !== input.accountId);
            if (next.length === stored.accounts.length) {
              return yield* notFound(`Outlook account ${input.accountId} not found.`);
            }
            stored.accounts = next;
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "refreshToken": {
            const account = stored.accounts.find((a) => a.id === input.accountId);
            if (!account) return yield* notFound(`Outlook account ${input.accountId} not found.`);
            yield* refreshAccountTokenLocked(account, { force: true });
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "respondSendConfirmation": {
            const entry = pendingConfirmations.get(input.confirmationId);
            if (!entry) {
              return yield* notFound("Outlook send confirmation not found or already resolved.");
            }
            pendingConfirmations.delete(input.confirmationId);
            yield* Deferred.succeed(entry.deferred, input.decision).pipe(Effect.ignore);
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "setAgentAccess": {
            const account = stored.accounts.find((a) => a.id === input.accountId);
            if (!account) return yield* notFound(`Outlook account ${input.accountId} not found.`);
            account.allowedAgentIds = [
              ...new Set(input.allowedAgentIds.map((id) => id.trim()).filter(Boolean)),
            ];
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
        }
      }),
    );
  });

  return {
    snapshot,
    action,
    handleOAuthCallback,
    executeGraphTool,
    requestSendDraftApproval,
  };
});

export type BotOutlook = Effect.Success<ReturnType<typeof makeBotOutlook>>;
