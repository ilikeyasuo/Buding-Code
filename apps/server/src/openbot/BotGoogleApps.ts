import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { registerSecretValue } from "@t3tools/openbot-vendor/mcp-access";
import {
  OPENBOT_GOOGLE_APPS,
  OpenBotChannelError,
  type OpenBotGoogleApp,
  type OpenBotGoogleAppCalls,
  type OpenBotGoogleAppPermission,
  type OpenBotGoogleAppsAccount,
  type OpenBotGoogleAppsAction,
  type OpenBotGoogleAppsAgentPolicy,
  type OpenBotGoogleAppsResult,
  type OpenBotGoogleAppsSnapshot,
  type OpenBotGoogleAppsStop,
  type OpenBotGoogleAppsStopCard,
  type OpenBotGoogleAppsUsage,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { routineCipher } from "./routineCipher.ts";

export const OPENBOT_GOOGLE_APPS_OAUTH_CALLBACK_PATH = "/api/openbot/google-apps/oauth/callback";
export const DEFAULT_GOOGLE_CLIENT_ID =
  "377728991172-kkk4955ok8li6dbav7al3pdu3cs55nft.apps.googleusercontent.com";
export const GOOGLE_CLIENT_ID_PATTERN =
  /^[0-9]{1,30}-[a-z0-9]{1,64}\.apps\.googleusercontent\.com$/u;
export const GOOGLE_OAUTH_TOKEN_PATH = "/v1/google/oauth/token";
export const GOOGLE_APPS_FREE_CALLS = 5_000;
const GOOGLE_APPS_CALLS_PER_CREDIT = 50;
export const GOOGLE_APPS_SEARCH_CALLS = 10;
const GOOGLE_APPS_DEFAULT_LIMIT = 5_000;
const GOOGLE_APPS_LIMIT_MAX = 100_000;
const GOOGLE_APPS_DEFAULT_DAILY_LIMIT = 500;
const GMAIL_API_URL = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_REQUEST_TIMEOUT_MS = 20_000;
const GMAIL_BODY_LIMIT = 4 * 1024 * 1024;
const GMAIL_PREVIEW_BODY_LIMIT = 6_000;
const GMAIL_PREVIEW_PART_LIMIT = 3_500;
const MONTHLY_BILLED_APPS: ReadonlySet<OpenBotGoogleApp> = new Set(["gmail", "calendar", "drive"]);

const PACIFIC_DAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";
const OAUTH_STATE_TTL_MS = 10 * 60_000;

const GOOGLE_SCOPE_PREFIX = "https://www.googleapis.com/auth/";

function joinGoogleScopes(...names: readonly string[]): string {
  return names.map((name) => `${GOOGLE_SCOPE_PREFIX}${name}`).join(" ");
}

export const GOOGLE_MCP_SCOPES: Readonly<Record<string, string>> = {
  "https://gmailmcp.googleapis.com/mcp/v1": joinGoogleScopes(
    "gmail.readonly",
    "gmail.compose",
    "gmail.modify",
  ),
  "https://drivemcp.googleapis.com/mcp/v1": joinGoogleScopes("drive.readonly", "drive.file"),
  "https://docsmcp.googleapis.com/mcp/v1": joinGoogleScopes(
    "drive.readonly",
    "drive.file",
    "documents.readonly",
    "documents",
  ),
  "https://sheetsmcp.googleapis.com/mcp/v1": joinGoogleScopes(
    "drive.readonly",
    "drive.file",
    "spreadsheets.readonly",
    "spreadsheets",
  ),
  "https://slidesmcp.googleapis.com/mcp/v1": joinGoogleScopes(
    "drive.readonly",
    "drive.file",
    "presentations.readonly",
    "presentations",
  ),
  "https://calendarmcp.googleapis.com/mcp/v1": joinGoogleScopes(
    "calendar.calendarlist.readonly",
    "calendar.events.freebusy",
    "calendar.events.readonly",
    "calendar.events",
  ),
};

export type GoogleOAuthTokenRequest =
  | {
      readonly grant: "authorization_code";
      readonly clientId: string;
      readonly code: string;
      readonly codeVerifier: string;
      readonly redirectUri: string;
      readonly resource?: string;
      readonly usage?: { readonly day: string; readonly count: number };
      readonly apps?: Readonly<Record<string, number>>;
    }
  | {
      readonly grant: "refresh_token";
      readonly clientId: string;
      readonly refreshToken: string;
      readonly resource?: string;
      readonly usage?: { readonly day: string; readonly count: number };
      readonly apps?: Readonly<Record<string, number>>;
    };

export type GoogleTokenBroker = (
  request: GoogleOAuthTokenRequest,
  signal: AbortSignal,
) => Promise<Response>;

export interface GoogleHost {
  readonly prepare: () => Effect.Effect<void, Error>;
  readonly ticket: (
    signal: AbortSignal,
  ) => Promise<{ readonly ticket: string; readonly signalUrl: string } | null>;
}

export interface GoogleSignIn {
  readonly clientId: string;
  readonly broker: GoogleTokenBroker;
  readonly prepare: () => Effect.Effect<void, Error>;
}

export function isGoogleSignInApp(
  resource: string,
  app: { readonly clientSecret?: string | undefined },
): boolean {
  return Object.hasOwn(GOOGLE_MCP_SCOPES, resource) && app.clientSecret === undefined;
}

export function googleTokenUrl(signalUrl: string): string {
  const url = new URL(signalUrl);
  url.protocol = url.protocol === "ws:" ? "http:" : "https:";
  url.pathname = GOOGLE_OAUTH_TOKEN_PATH;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function createGoogleTokenBroker(
  host: GoogleHost,
  httpFetch: typeof fetch = globalThis.fetch,
): GoogleTokenBroker {
  return async (request, signal) => {
    const ticket = await host.ticket(signal).catch(() => null);
    signal.throwIfAborted();
    if (!ticket) {
      throw new Error("Sign in to OpenBot to connect Google Apps with the managed token broker.");
    }
    return httpFetch(googleTokenUrl(ticket.signalUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${ticket.ticket}`,
      },
      body: JSON.stringify(request),
      redirect: "error",
      signal,
    });
  };
}

async function readGoogleBrokerRefusal(response: Response): Promise<string | null> {
  if (response.ok) return null;
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  if (
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    (body as Record<string, unknown>).error === "openbot_broker" &&
    typeof (body as Record<string, unknown>).code === "string"
  ) {
    return (body as Record<string, string>).code ?? null;
  }
  return null;
}

function googleBrokerTokenRequest(
  form: URLSearchParams,
  clientId: string,
): GoogleOAuthTokenRequest | null {
  const resource = form.get("resource");
  const optional = resource ? { resource } : {};
  const grant = form.get("grant_type");
  if (grant === "authorization_code") {
    const code = form.get("code");
    const codeVerifier = form.get("code_verifier");
    const redirectUri = form.get("redirect_uri");
    if (!code || !codeVerifier || !redirectUri) return null;
    return { grant, clientId, code, codeVerifier, redirectUri, ...optional };
  }
  if (grant === "refresh_token") {
    const refreshToken = form.get("refresh_token");
    if (!refreshToken) return null;
    return { grant, clientId, refreshToken, ...optional };
  }
  return null;
}

export function withGoogleTokenBroker(
  httpFetch: typeof fetch,
  google: Pick<GoogleSignIn, "clientId" | "broker">,
  signal: AbortSignal,
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = input instanceof URL ? input.href : typeof input === "string" ? input : input.url;
    if (
      init?.method !== "POST" ||
      url !== GOOGLE_TOKEN_ENDPOINT ||
      !(init.body instanceof URLSearchParams)
    ) {
      return httpFetch(input, init);
    }
    const form = init.body;
    if (form.get("client_id") !== google.clientId) return httpFetch(input, init);
    const request = googleBrokerTokenRequest(form, google.clientId);
    if (!request) return httpFetch(input, init);
    const activeSignal = init.signal ?? signal;
    const response = await google.broker(request, activeSignal);
    const refusal = await readGoogleBrokerRefusal(response);
    if (refusal === "monthly_limit") {
      throw new Error("Google Apps monthly usage limit reached.");
    }
    if (refusal !== null) {
      throw new Error(`Google Apps sign-in broker is unavailable (${refusal}).`);
    }
    return response;
  }) as typeof fetch;
}

const isAllowedGoogleApiUrl = (rawUrl: string): boolean => {
  const parsed = URL.parse(rawUrl);
  if (!parsed || parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "googleapis.com" || host.endsWith(".googleapis.com");
};

const GOOGLE_APP_SCOPES: Readonly<Record<OpenBotGoogleApp, readonly string[]>> = {
  gmail: [
    `${GOOGLE_SCOPE_PREFIX}gmail.readonly`,
    `${GOOGLE_SCOPE_PREFIX}gmail.compose`,
    `${GOOGLE_SCOPE_PREFIX}gmail.modify`,
  ],
  calendar: [
    `${GOOGLE_SCOPE_PREFIX}calendar.calendarlist.readonly`,
    `${GOOGLE_SCOPE_PREFIX}calendar.events.freebusy`,
    `${GOOGLE_SCOPE_PREFIX}calendar.events.readonly`,
    `${GOOGLE_SCOPE_PREFIX}calendar.events`,
  ],
  drive: [`${GOOGLE_SCOPE_PREFIX}drive.readonly`, `${GOOGLE_SCOPE_PREFIX}drive.file`],
  docs: [
    `${GOOGLE_SCOPE_PREFIX}drive.readonly`,
    `${GOOGLE_SCOPE_PREFIX}drive.file`,
    `${GOOGLE_SCOPE_PREFIX}documents.readonly`,
    `${GOOGLE_SCOPE_PREFIX}documents`,
  ],
  sheets: [
    `${GOOGLE_SCOPE_PREFIX}drive.readonly`,
    `${GOOGLE_SCOPE_PREFIX}drive.file`,
    `${GOOGLE_SCOPE_PREFIX}spreadsheets.readonly`,
    `${GOOGLE_SCOPE_PREFIX}spreadsheets`,
  ],
  slides: [
    `${GOOGLE_SCOPE_PREFIX}drive.readonly`,
    `${GOOGLE_SCOPE_PREFIX}drive.file`,
    `${GOOGLE_SCOPE_PREFIX}presentations.readonly`,
    `${GOOGLE_SCOPE_PREFIX}presentations`,
  ],
};

const isGoogleApp = (value: unknown): value is OpenBotGoogleApp =>
  typeof value === "string" && (OPENBOT_GOOGLE_APPS as readonly string[]).includes(value);

interface MutableGoogleAppCalls {
  gmail: number;
  calendar: number;
  drive: number;
  docs: number;
  sheets: number;
  slides: number;
}

interface StoredGoogleAccount {
  id: string;
  email: string;
  displayName: string | null;
  apps: OpenBotGoogleApp[];
  scopes: string[];
  connectedAt: string;
  expiresAt: string | null;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  status: "connected" | "expired" | "error";
  lastError: string | null;
}

interface StoredGoogleAppsFile {
  version: 1;
  oauth: {
    clientId: string | null;
    encryptedClientSecret: string | null;
    redirectUri: string | null;
  };
  accounts: StoredGoogleAccount[];
  usage: {
    month: string;
    calls: MutableGoogleAppCalls;
    paidCredits: number;
    limitCredits: number | null;
    stopped: OpenBotGoogleAppsStop | null;
    dailyDay: string;
    dailyUsed: number;
    dailyLimit: number;
    dailyStopped?: boolean;
    perAgentCalls: Record<string, MutableGoogleAppCalls>;
    perAgentDaily: Record<string, { day: string; used: number }>;
  };
  agentPolicies: Record<string, OpenBotGoogleAppsAgentPolicy>;
}

interface PendingOAuthSession {
  readonly state: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly apps: readonly OpenBotGoogleApp[];
  readonly scopes: readonly string[];
  readonly expiresAt: number;
}

export interface GmailDraftPreview {
  readonly draftId: string;
  readonly messageId: string;
  readonly accountId: string;
  readonly from: string;
  readonly to: string;
  readonly cc: string;
  readonly bcc: string;
  readonly subject: string;
  readonly body: string;
  readonly textBody: string;
  readonly bodyCut: boolean;
  readonly attachments: readonly string[];
}

export interface BotGoogleAppsOptions {
  readonly httpFetch?: typeof fetch;
  readonly tokenBroker?: GoogleTokenBroker;
  readonly brokerHost?: GoogleHost;
  readonly defaultClientId?: string;
  readonly now?: () => number;
  readonly resolveOrigin?: () => Effect.Effect<string> | string;
  readonly onStopCard?: (
    card: OpenBotGoogleAppsStopCard,
    agentId?: string,
  ) => Effect.Effect<void> | void;
  readonly onAudit?: (entry: {
    readonly actor: string;
    readonly action: string;
    readonly target: string;
    readonly summary: string;
    readonly outcome: "succeeded" | "failed" | "denied";
  }) => Effect.Effect<void>;
}

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const emptyCalls = (): MutableGoogleAppCalls => ({
  gmail: 0,
  calendar: 0,
  drive: 0,
  docs: 0,
  sheets: 0,
  slides: 0,
});

const parseCallCount = (value: unknown): number =>
  typeof value === "number" && value >= 0 ? Math.floor(value) : 0;

const parseCallsRecord = (raw: Record<string, unknown>): MutableGoogleAppCalls => ({
  gmail: parseCallCount(raw.gmail),
  calendar: parseCallCount(raw.calendar),
  drive: parseCallCount(raw.drive),
  docs: parseCallCount(raw.docs),
  sheets: parseCallCount(raw.sheets),
  slides: parseCallCount(raw.slides),
});

const monthKey = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms)).slice(0, 7);
const dayKey = (ms: number): string => PACIFIC_DAY_FORMATTER.format(ms);
const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

function googleAppsMonthEndMs(month: string): number {
  const [year, monthNumber] = month.split("-").map(Number);
  return Date.UTC(year ?? 1970, monthNumber ?? 1, 1);
}

const monthlyBilledCallTotal = (calls: OpenBotGoogleAppCalls): number =>
  calls.gmail + calls.calendar + calls.drive;

const allowanceFor = (paidCredits: number): number =>
  GOOGLE_APPS_FREE_CALLS + paidCredits * GOOGLE_APPS_CALLS_PER_CREDIT;

const gmailHtmlToText = (html: string): string =>
  html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/giu, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/giu, "\n")
    .replace(/<[^>]+>/gu, "")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\n{3,}/gu, "\n\n");

interface RawGmailPart {
  readonly mimeType?: string;
  readonly filename?: string;
  readonly headers?: ReadonlyArray<{ readonly name?: string; readonly value?: string }>;
  readonly body?: { readonly data?: string };
  readonly parts?: ReadonlyArray<RawGmailPart>;
}

const extractGmailPartText = (
  part: RawGmailPart,
  mimeType: string,
  attachments: string[],
): string | null => {
  if (part.filename) {
    attachments.push(part.filename);
    return null;
  }
  let found: string | null = null;
  if (part.mimeType?.toLowerCase() === mimeType && typeof part.body?.data === "string") {
    found = Buffer.from(part.body.data, "base64url").toString("utf8");
  }
  for (const child of part.parts ?? []) {
    const childText = extractGmailPartText(child, mimeType, attachments);
    found ??= childText;
  }
  return found;
};

const readBoundedText = async (
  response: Response,
  limitBytes: number,
): Promise<
  { readonly ok: true; readonly text: string } | { readonly ok: false; readonly tooLarge: boolean }
> => {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limitBytes) {
    return { ok: false, tooLarge: true };
  }
  if (!response.body) {
    try {
      const buf = new Uint8Array(await response.arrayBuffer());
      if (buf.byteLength > limitBytes) return { ok: false, tooLarge: true };
      return { ok: true, text: Buffer.from(buf).toString("utf8") };
    } catch {
      return { ok: false, tooLarge: false };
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
        return { ok: false, tooLarge: true };
      }
      chunks.push(next.value);
    }
  } catch {
    return { ok: false, tooLarge: false };
  } finally {
    reader.releaseLock();
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
};

const isInsufficientScopeResponse = (status: number, body: string): boolean =>
  status === 403 &&
  /insufficient_scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficientPermissions/iu.test(body);

const permissionRank = (permission: OpenBotGoogleAppPermission): number =>
  permission === "write" ? 2 : permission === "read" ? 1 : 0;

const base64UrlSha256 = (verifier: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return Buffer.from(digest).toString("base64url");
  });

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const defaultFile = (nowMs: number): StoredGoogleAppsFile => ({
  version: 1,
  oauth: {
    clientId: null,
    encryptedClientSecret: null,
    redirectUri: null,
  },
  accounts: [],
  usage: {
    month: monthKey(nowMs),
    calls: emptyCalls(),
    paidCredits: 0,
    limitCredits: GOOGLE_APPS_DEFAULT_LIMIT,
    stopped: null,
    dailyDay: dayKey(nowMs),
    dailyUsed: 0,
    dailyLimit: GOOGLE_APPS_DEFAULT_DAILY_LIMIT,
    dailyStopped: false,
    perAgentCalls: {},
    perAgentDaily: {},
  },
  agentPolicies: {},
});

const parseStoredFile = (raw: string, nowMs: number): StoredGoogleAppsFile => {
  const fallback = defaultFile(nowMs);
  let parsed: unknown;
  try {
    parsed = decodeUnknownJson(raw);
  } catch {
    return fallback;
  }
  if (!isRecord(parsed) || parsed.version !== 1) return fallback;
  const oauth = isRecord(parsed.oauth) ? parsed.oauth : {};
  const usage = isRecord(parsed.usage) ? parsed.usage : {};
  const rawCalls = isRecord(usage.calls) ? usage.calls : {};
  const calls = parseCallsRecord(rawCalls);
  const perAgentCalls: Record<string, MutableGoogleAppCalls> = {};
  if (isRecord(usage.perAgentCalls)) {
    for (const [agentId, entry] of Object.entries(usage.perAgentCalls)) {
      if (!isRecord(entry)) continue;
      perAgentCalls[agentId] = parseCallsRecord(entry);
    }
  }
  const perAgentDaily: Record<string, { day: string; used: number }> = {};
  if (isRecord(usage.perAgentDaily)) {
    for (const [agentId, entry] of Object.entries(usage.perAgentDaily)) {
      if (isRecord(entry) && typeof entry.day === "string" && typeof entry.used === "number") {
        perAgentDaily[agentId] = { day: entry.day, used: Math.max(0, Math.floor(entry.used)) };
      }
    }
  }
  const accounts: StoredGoogleAccount[] = [];
  if (Array.isArray(parsed.accounts)) {
    for (const item of parsed.accounts) {
      if (
        isRecord(item) &&
        typeof item.id === "string" &&
        typeof item.email === "string" &&
        typeof item.encryptedAccessToken === "string" &&
        (item.status === "connected" || item.status === "expired" || item.status === "error")
      ) {
        const apps = Array.isArray(item.apps) ? item.apps.filter(isGoogleApp) : [];
        accounts.push({
          id: item.id,
          email: item.email,
          displayName: typeof item.displayName === "string" ? item.displayName : null,
          apps,
          scopes: Array.isArray(item.scopes)
            ? item.scopes.filter((s): s is string => typeof s === "string")
            : [],
          connectedAt: typeof item.connectedAt === "string" ? item.connectedAt : "",
          expiresAt: typeof item.expiresAt === "string" ? item.expiresAt : null,
          encryptedAccessToken: item.encryptedAccessToken,
          encryptedRefreshToken:
            typeof item.encryptedRefreshToken === "string" ? item.encryptedRefreshToken : null,
          status: item.status,
          lastError: typeof item.lastError === "string" ? item.lastError : null,
        });
      }
    }
  }
  const agentPolicies: Record<string, OpenBotGoogleAppsAgentPolicy> = {};
  if (isRecord(parsed.agentPolicies)) {
    for (const [agentId, rawPolicy] of Object.entries(parsed.agentPolicies)) {
      if (!isRecord(rawPolicy) || !isRecord(rawPolicy.apps)) continue;
      const rawApps = rawPolicy.apps;
      const readPerm = (v: unknown): OpenBotGoogleAppPermission | null =>
        v === "write" || v === "read" || v === "none" ? v : null;
      const gmail = readPerm(rawApps.gmail);
      const calendar = readPerm(rawApps.calendar);
      const drive = readPerm(rawApps.drive);
      const docs = readPerm(rawApps.docs);
      const sheets = readPerm(rawApps.sheets);
      const slides = readPerm(rawApps.slides);
      if (
        gmail === null ||
        calendar === null ||
        drive === null ||
        docs === null ||
        sheets === null ||
        slides === null
      ) {
        continue;
      }
      agentPolicies[agentId] = {
        agentId,
        enabled: rawPolicy.enabled !== false,
        apps: {
          gmail,
          calendar,
          drive,
          docs,
          sheets,
          slides,
        },
        dailyLimit:
          typeof rawPolicy.dailyLimit === "number" && rawPolicy.dailyLimit > 0
            ? Math.floor(rawPolicy.dailyLimit)
            : null,
        allowedAccountIds: Array.isArray(rawPolicy.allowedAccountIds)
          ? rawPolicy.allowedAccountIds.filter((id): id is string => typeof id === "string")
          : [],
      };
    }
  }
  return {
    version: 1,
    oauth: {
      clientId: typeof oauth.clientId === "string" ? oauth.clientId : null,
      encryptedClientSecret:
        typeof oauth.encryptedClientSecret === "string" ? oauth.encryptedClientSecret : null,
      redirectUri: typeof oauth.redirectUri === "string" ? oauth.redirectUri : null,
    },
    accounts,
    usage: {
      month: typeof usage.month === "string" ? usage.month : fallback.usage.month,
      calls,
      paidCredits:
        typeof usage.paidCredits === "number" && usage.paidCredits >= 0
          ? Math.floor(usage.paidCredits)
          : 0,
      limitCredits:
        usage.limitCredits === null
          ? null
          : typeof usage.limitCredits === "number" &&
              usage.limitCredits >= 0 &&
              usage.limitCredits <= GOOGLE_APPS_LIMIT_MAX
            ? Math.floor(usage.limitCredits)
            : GOOGLE_APPS_DEFAULT_LIMIT,
      stopped: usage.stopped === "limit" || usage.stopped === "credits" ? usage.stopped : null,
      dailyDay: typeof usage.dailyDay === "string" ? usage.dailyDay : fallback.usage.dailyDay,
      dailyUsed:
        typeof usage.dailyUsed === "number" && usage.dailyUsed >= 0
          ? Math.floor(usage.dailyUsed)
          : 0,
      dailyLimit:
        typeof usage.dailyLimit === "number" && usage.dailyLimit > 0
          ? Math.floor(usage.dailyLimit)
          : GOOGLE_APPS_DEFAULT_DAILY_LIMIT,
      dailyStopped: usage.dailyStopped === true,
      perAgentCalls,
      perAgentDaily,
    },
    agentPolicies,
  };
};

export interface GoogleAppsTakeOutcome {
  readonly allowed: boolean;
  readonly stopCard: OpenBotGoogleAppsStopCard | null;
  readonly refusalMessage: string | null;
}

export const makeBotGoogleApps = Effect.fn("OpenBot.googleApps")(function* (
  stateDir: string,
  changed: () => void,
  options: BotGoogleAppsOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const clock = yield* Clock.Clock;
  const secrets = yield* ServerSecretStore;
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const envOpt = yield* Effect.serviceOption(HostProcess.Environment);
  const key = yield* secrets.getOrCreateRandom("openbot-google-apps-key", 32);
  const rawCipher = routineCipher(key);
  const cipher = {
    encrypt: (plaintext: string): string => rawCipher.encrypt(plaintext).toString("base64"),
    decrypt: (encoded: string): string | null => {
      try {
        return rawCipher.decrypt(Buffer.from(encoded, "base64"));
      } catch {
        return null;
      }
    },
  };
  const httpFetch = options.httpFetch ?? globalThis.fetch;
  const filePath = path.join(stateDir, "openbot-google-apps-v1.json");
  const lock = Semaphore.makeUnsafe(1);

  const nowMs = Effect.gen(function* () {
    return options.now ? options.now() : yield* Clock.currentTimeMillis;
  });

  const initialNow = yield* nowMs;
  const existingRaw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  let state: StoredGoogleAppsFile = existingRaw
    ? parseStoredFile(existingRaw, initialNow)
    : defaultFile(initialNow);
  if (state.oauth.encryptedClientSecret) {
    const secret = cipher.decrypt(state.oauth.encryptedClientSecret);
    if (secret) registerSecretValue(secret);
  }
  for (const account of state.accounts) {
    const access = cipher.decrypt(account.encryptedAccessToken);
    if (access) registerSecretValue(access);
    if (account.encryptedRefreshToken) {
      const refresh = cipher.decrypt(account.encryptedRefreshToken);
      if (refresh) registerSecretValue(refresh);
    }
  }
  let lastStopCard: OpenBotGoogleAppsStopCard | null = null;
  const pendingOAuth = new Map<string, PendingOAuthSession>();

  const envFallbackClientId = Option.isSome(envOpt)
    ? (envOpt.value.OPENBOT_GOOGLE_CLIENT_ID?.trim() ?? "")
    : "";
  const effectiveDefaultClientId =
    options.defaultClientId?.trim() || envFallbackClientId || DEFAULT_GOOGLE_CLIENT_ID;

  const resolveGoogleClientId = Effect.fn("BotGoogleApps.resolveClientId")(function* () {
    if (state.oauth.clientId && state.oauth.clientId.trim().length > 0) {
      return state.oauth.clientId.trim();
    }
    const envClientId = yield* Config.option(Config.String("OPENBOT_GOOGLE_CLIENT_ID")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const trimmed = Option.getOrElse(envClientId, () => "").trim();
    if (trimmed) return trimmed;
    const configuredDefault = options.defaultClientId?.trim() || DEFAULT_GOOGLE_CLIENT_ID;
    return GOOGLE_CLIENT_ID_PATTERN.test(configuredDefault)
      ? configuredDefault
      : DEFAULT_GOOGLE_CLIENT_ID;
  });

  const resolveTokenBroker = (): GoogleTokenBroker | null => {
    if (options.tokenBroker) return options.tokenBroker;
    if (options.brokerHost) return createGoogleTokenBroker(options.brokerHost, httpFetch);
    const envRecord = Option.isSome(envOpt) ? envOpt.value : {};
    const brokerBase =
      envRecord.OPENBOT_GOOGLE_TOKEN_BROKER_URL?.trim() ||
      envRecord.OPENBOT_AUTH_API_URL?.trim() ||
      envRecord.T3CODE_RELAY_URL?.trim() ||
      "";
    const brokerToken =
      envRecord.OPENBOT_GOOGLE_TOKEN_BROKER_TOKEN?.trim() ||
      envRecord.T3CODE_HOST_TOKEN?.trim() ||
      envRecord.T3CODE_RELAY_TOKEN?.trim() ||
      "";
    if (!brokerBase || !brokerToken) return null;
    if (!URL.parse(brokerBase)) return null;
    return createGoogleTokenBroker(
      {
        prepare: () => Effect.void,
        ticket: async () => ({ ticket: brokerToken, signalUrl: brokerBase }),
      },
      httpFetch,
    );
  };

  const exchangeGoogleToken = Effect.fn("BotGoogleApps.exchangeToken")(function* (input: {
    readonly clientId: string;
    readonly clientSecret: string | null;
    readonly form: URLSearchParams;
    readonly apps?: readonly OpenBotGoogleApp[];
  }): Effect.fn.Return<Response, OpenBotChannelError> {
    const broker = resolveTokenBroker();
    const usesBroker =
      broker !== null && input.clientSecret === null && input.clientId === DEFAULT_GOOGLE_CLIENT_ID;
    if (usesBroker) {
      const baseRequest = googleBrokerTokenRequest(input.form, input.clientId);
      if (baseRequest) {
        const currentMs = yield* nowMs;
        rollUsage(currentMs);
        const usageReport = {
          day: state.usage.dailyDay,
          count: state.usage.dailyUsed,
        };
        const appsReport =
          input.apps && input.apps.length > 0
            ? Object.fromEntries(input.apps.map((app) => [app, state.usage.calls[app]]))
            : undefined;
        let response = yield* Effect.tryPromise({
          try: (signal) =>
            broker(
              {
                ...baseRequest,
                usage: usageReport,
                ...(appsReport ? { apps: appsReport } : {}),
              },
              AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_TIMEOUT_MS)]),
            ),
          catch: (cause) =>
            failed(
              `Google token broker request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
        });
        let refusal = yield* Effect.promise(() => readGoogleBrokerRefusal(response));
        if (refusal === "invalid_request") {
          response = yield* Effect.tryPromise({
            try: (signal) =>
              broker(
                baseRequest,
                AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_TIMEOUT_MS)]),
              ),
            catch: (cause) =>
              failed(
                `Google token broker retry failed: ${cause instanceof Error ? cause.message : String(cause)}`,
              ),
          });
          refusal = yield* Effect.promise(() => readGoogleBrokerRefusal(response));
        }
        if (refusal === "monthly_limit") {
          return yield* refused("Google Apps monthly usage limit reached.");
        }
        if (refusal !== null) {
          return yield* failed(`Google Apps token broker is unavailable (${refusal}).`);
        }
        return response;
      }
    }
    return yield* Effect.tryPromise({
      try: (signal) =>
        httpFetch(GOOGLE_TOKEN_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: input.form.toString(),
          signal: AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_TIMEOUT_MS)]),
        }),
      catch: (cause) => failed(`Google OAuth token exchange failed: ${String(cause)}`),
    });
  });

  const emitStopCard = (card: OpenBotGoogleAppsStopCard, agentId?: string): Effect.Effect<void> => {
    if (!options.onStopCard) return Effect.void;
    const outcome = options.onStopCard(card, agentId);
    return Effect.isEffect(outcome) ? outcome.pipe(Effect.asVoid, Effect.ignore) : Effect.void;
  };

  const rollUsage = (currentMs: number) => {
    const currentMonth = monthKey(currentMs);
    if (state.usage.month !== currentMonth) {
      state.usage.month = currentMonth;
      state.usage.calls = emptyCalls();
      state.usage.paidCredits = 0;
      state.usage.stopped = null;
      state.usage.perAgentCalls = {};
      lastStopCard = null;
    }
    const currentDay = dayKey(currentMs);
    if (state.usage.dailyDay !== currentDay) {
      state.usage.dailyDay = currentDay;
      state.usage.dailyUsed = 0;
      state.usage.dailyStopped = false;
      state.usage.perAgentDaily = {};
      if (state.usage.stopped === null) {
        lastStopCard = null;
      }
    }
  };

  const persist = Effect.fn("BotGoogleApps.persist")(function* () {
    yield* fs
      .makeDirectory(stateDir, { recursive: true })
      .pipe(
        Effect.mapError((cause) =>
          failed(`Could not create Google Apps directory: ${String(cause)}`),
        ),
      );
    yield* writeFileStringAtomically({
      filePath,
      contents: `${encodeUnknownJson(state)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError((cause) => failed(`Could not persist Google Apps state: ${String(cause)}`)),
    );
  });

  const prunePendingOAuth = (currentMs: number) => {
    for (const [keyState, session] of pendingOAuth) {
      if (session.expiresAt <= currentMs) pendingOAuth.delete(keyState);
    }
  };

  const toPublicAccount = (account: StoredGoogleAccount): OpenBotGoogleAppsAccount => ({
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
  });

  const usageView = (currentMs: number): OpenBotGoogleAppsUsage => {
    rollUsage(currentMs);
    return {
      month: state.usage.month,
      resetsAt: googleAppsMonthEndMs(state.usage.month),
      freeCalls: GOOGLE_APPS_FREE_CALLS,
      callsPerCredit: GOOGLE_APPS_CALLS_PER_CREDIT,
      calls: { ...state.usage.calls },
      paidCredits: state.usage.paidCredits,
      limitCredits: state.usage.limitCredits,
      stopped: state.usage.stopped ?? (state.usage.dailyStopped ? "limit" : null),
      dailyDay: state.usage.dailyDay,
      dailyUsed: state.usage.dailyUsed,
      dailyLimit: state.usage.dailyLimit,
      perAgentCalls: Object.fromEntries(
        Object.entries(state.usage.perAgentCalls).map(([id, calls]) => [id, { ...calls }]),
      ),
    };
  };

  const snapshotAt = (currentMs: number): OpenBotGoogleAppsSnapshot => {
    prunePendingOAuth(currentMs);
    return {
      accounts: state.accounts.map(toPublicAccount),
      usage: usageView(currentMs),
      agentPolicies: Object.values(state.agentPolicies).map((policy) => ({
        ...policy,
        apps: { ...policy.apps },
        allowedAccountIds: [...policy.allowedAccountIds],
      })),
      oauthConfig: {
        clientId: state.oauth.clientId ?? effectiveDefaultClientId,
        hasClientSecret: state.oauth.encryptedClientSecret !== null,
        redirectUri: state.oauth.redirectUri,
      },
      pendingOAuthCount: pendingOAuth.size,
      stopCard: lastStopCard,
    };
  };

  const snapshot = (): OpenBotGoogleAppsSnapshot =>
    snapshotAt(options.now ? options.now() : clock.currentTimeMillisUnsafe());

  const makeStopCard = (
    stop: OpenBotGoogleAppsStop,
    app: OpenBotGoogleApp,
    message: string,
  ): OpenBotGoogleAppsStopCard => {
    const allowance =
      state.usage.limitCredits === null
        ? allowanceFor(state.usage.paidCredits)
        : allowanceFor(state.usage.limitCredits);
    return {
      stop,
      app,
      message,
      resetsAt: googleAppsMonthEndMs(state.usage.month),
      limitCredits: state.usage.limitCredits,
      callsUsed: monthlyBilledCallTotal(state.usage.calls),
      allowance,
    };
  };

  const checkAgentPermission = (
    agentId: string | undefined,
    app: OpenBotGoogleApp,
    required: OpenBotGoogleAppPermission,
    accountId?: string,
  ): string | null => {
    if (!agentId) return null;
    const policy = state.agentPolicies[agentId];
    if (!policy) return null;
    if (!policy.enabled) return `Google Apps access is disabled for agent ${agentId}.`;
    if (permissionRank(policy.apps[app]) < permissionRank(required)) {
      return `Agent ${agentId} does not have ${required} permission for Google ${app}.`;
    }
    if (
      accountId &&
      policy.allowedAccountIds.length > 0 &&
      !policy.allowedAccountIds.includes(accountId)
    ) {
      return `Agent ${agentId} is not allowed to use Google account ${accountId}.`;
    }
    return null;
  };

  const take = Effect.fn("BotGoogleApps.take")(function* (input: {
    readonly app: OpenBotGoogleApp;
    readonly calls: number;
    readonly agentId?: string;
    readonly permission?: OpenBotGoogleAppPermission;
    readonly accountId?: string;
  }): Effect.fn.Return<GoogleAppsTakeOutcome, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const currentMs = yield* nowMs;
        rollUsage(currentMs);

        const permError = checkAgentPermission(
          input.agentId,
          input.app,
          input.permission ?? "read",
          input.accountId,
        );
        if (permError) {
          return { allowed: false, stopCard: null, refusalMessage: permError };
        }

        const calls = Math.max(1, Math.floor(input.calls));
        const isMonthlyBilled = MONTHLY_BILLED_APPS.has(input.app);

        if (!isMonthlyBilled && state.usage.dailyUsed + calls > state.usage.dailyLimit) {
          const message = `Google Apps daily limit reached (${state.usage.dailyUsed}/${state.usage.dailyLimit} calls today).`;
          const stopCard = makeStopCard("limit", input.app, message);
          state.usage.dailyStopped = true;
          lastStopCard = stopCard;
          yield* persist();
          yield* emitStopCard(stopCard, input.agentId);
          changed();
          return { allowed: false, stopCard, refusalMessage: message };
        }

        if (input.agentId) {
          const policy = state.agentPolicies[input.agentId];
          if (policy?.dailyLimit != null) {
            const currentDay = state.usage.dailyDay;
            const agentDaily = state.usage.perAgentDaily[input.agentId];
            const used = agentDaily?.day === currentDay ? agentDaily.used : 0;
            if (used + calls > policy.dailyLimit) {
              const message = `Agent ${input.agentId} reached its Google Apps daily limit (${used}/${policy.dailyLimit}).`;
              const stopCard = makeStopCard("limit", input.app, message);
              lastStopCard = stopCard;
              yield* emitStopCard(stopCard, input.agentId);
              changed();
              return { allowed: false, stopCard, refusalMessage: message };
            }
          }
        }

        if (isMonthlyBilled) {
          const totalAfter = monthlyBilledCallTotal(state.usage.calls) + calls;
          const maxAllowed =
            state.usage.limitCredits === null
              ? Number.MAX_SAFE_INTEGER
              : allowanceFor(state.usage.limitCredits);
          if (totalAfter > maxAllowed) {
            const message = `Monthly Google Apps allowance reached (${monthlyBilledCallTotal(state.usage.calls)}/${maxAllowed} calls this month). Raise the monthly limit in Settings to continue.`;
            const stopCard = makeStopCard("limit", input.app, message);
            state.usage.stopped = "limit";
            lastStopCard = stopCard;
            yield* persist();
            yield* emitStopCard(stopCard, input.agentId);
            changed();
            return { allowed: false, stopCard, refusalMessage: message };
          }

          // Track paid credits automatically beyond freeCalls when within limitCredits.
          if (totalAfter > allowanceFor(state.usage.paidCredits)) {
            const neededCredits = Math.ceil(
              (totalAfter - GOOGLE_APPS_FREE_CALLS) / GOOGLE_APPS_CALLS_PER_CREDIT,
            );
            if (state.usage.limitCredits !== null && neededCredits > state.usage.limitCredits) {
              const message = `Monthly Google Apps credit limit reached (${state.usage.limitCredits} credits).`;
              const stopCard = makeStopCard("limit", input.app, message);
              state.usage.stopped = "limit";
              lastStopCard = stopCard;
              yield* persist();
              yield* emitStopCard(stopCard, input.agentId);
              changed();
              return { allowed: false, stopCard, refusalMessage: message };
            }
            state.usage.paidCredits = Math.max(state.usage.paidCredits, neededCredits);
          }
        }

        state.usage.calls[input.app] += calls;
        if (!isMonthlyBilled) {
          state.usage.dailyUsed += calls;
        }
        if (input.agentId) {
          const perAgent = state.usage.perAgentCalls[input.agentId] ?? emptyCalls();
          perAgent[input.app] += calls;
          state.usage.perAgentCalls[input.agentId] = perAgent;
          const currentDay = state.usage.dailyDay;
          const prevDaily = state.usage.perAgentDaily[input.agentId];
          state.usage.perAgentDaily[input.agentId] = {
            day: currentDay,
            used: (prevDaily?.day === currentDay ? prevDaily.used : 0) + calls,
          };
        }
        yield* persist();
        changed();
        return { allowed: true, stopCard: null, refusalMessage: null };
      }),
    );
  });

  const give = Effect.fn("BotGoogleApps.give")(function* (input: {
    readonly app: OpenBotGoogleApp;
    readonly calls: number;
    readonly agentId?: string;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const currentMs = yield* nowMs;
        rollUsage(currentMs);
        const calls = Math.max(1, Math.floor(input.calls));
        state.usage.calls[input.app] = Math.max(0, state.usage.calls[input.app] - calls);
        if (!MONTHLY_BILLED_APPS.has(input.app)) {
          state.usage.dailyUsed = Math.max(0, state.usage.dailyUsed - calls);
          if (state.usage.dailyUsed < state.usage.dailyLimit) {
            state.usage.dailyStopped = false;
          }
        }
        const billedTotal = monthlyBilledCallTotal(state.usage.calls);
        state.usage.paidCredits =
          billedTotal > GOOGLE_APPS_FREE_CALLS
            ? Math.ceil((billedTotal - GOOGLE_APPS_FREE_CALLS) / GOOGLE_APPS_CALLS_PER_CREDIT)
            : 0;
        if (input.agentId) {
          const perAgent = state.usage.perAgentCalls[input.agentId];
          if (perAgent) {
            perAgent[input.app] = Math.max(0, perAgent[input.app] - calls);
          }
          const daily = state.usage.perAgentDaily[input.agentId];
          if (daily && daily.day === state.usage.dailyDay) {
            daily.used = Math.max(0, daily.used - calls);
          }
        }
        yield* persist().pipe(Effect.ignore);
        changed();
      }),
    );
  });

  const decryptAccountAccessToken = Effect.fn("BotGoogleApps.getAccessToken")(function* (
    account: StoredGoogleAccount,
    refreshOptions?: { readonly forceRefresh?: boolean; readonly failedToken?: string },
  ): Effect.fn.Return<string, OpenBotChannelError> {
    if (!refreshOptions?.forceRefresh) {
      const currentMs = yield* nowMs;
      const expiresMs = account.expiresAt ? Date.parse(account.expiresAt) : Number.NaN;
      const isExpired = Number.isFinite(expiresMs) && expiresMs <= currentMs + 60_000;
      if (!isExpired && account.status === "connected") {
        const decrypted = cipher.decrypt(account.encryptedAccessToken);
        if (decrypted) return decrypted;
      }
    }
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const latest = state.accounts.find((entry) => entry.id === account.id) ?? account;
        const currentMs = yield* nowMs;
        const expiresMs = latest.expiresAt ? Date.parse(latest.expiresAt) : Number.NaN;
        const isExpired = Number.isFinite(expiresMs) && expiresMs <= currentMs + 60_000;
        const currentDecrypted = cipher.decrypt(latest.encryptedAccessToken);
        if (currentDecrypted && latest.status === "connected") {
          if (refreshOptions?.forceRefresh) {
            if (refreshOptions.failedToken && currentDecrypted !== refreshOptions.failedToken) {
              return currentDecrypted;
            }
          } else if (!isExpired) {
            return currentDecrypted;
          }
        }
        const clientId = yield* resolveGoogleClientId();
        if (!latest.encryptedRefreshToken || !clientId) {
          latest.status = "expired";
          latest.lastError = "Access token expired and cannot be refreshed.";
          yield* persist().pipe(Effect.ignore);
          changed();
          return yield* refused(latest.lastError);
        }
        const refreshToken = cipher.decrypt(latest.encryptedRefreshToken);
        if (!refreshToken) {
          latest.status = "error";
          latest.lastError = "Could not decrypt Google OAuth refresh token.";
          yield* persist().pipe(Effect.ignore);
          changed();
          return yield* failed(latest.lastError);
        }
        const clientSecret = state.oauth.encryptedClientSecret
          ? cipher.decrypt(state.oauth.encryptedClientSecret)
          : null;
        if (state.oauth.encryptedClientSecret && !clientSecret) {
          return yield* failed("Could not decrypt Google OAuth client secret.");
        }
        const form = new URLSearchParams({
          grant_type: "refresh_token",
          client_id: clientId,
          refresh_token: refreshToken,
          ...(clientSecret ? { client_secret: clientSecret } : {}),
        });
        const response = yield* exchangeGoogleToken({
          clientId,
          clientSecret,
          form,
          apps: latest.apps,
        });
        if (!response.ok) {
          latest.status = "expired";
          latest.lastError = `Google token refresh returned HTTP ${response.status}.`;
          yield* persist().pipe(Effect.ignore);
          changed();
          return yield* refused(latest.lastError);
        }
        const payload = (yield* Effect.tryPromise({
          try: () => response.json(),
          catch: (cause) => failed(`Invalid Google token response: ${String(cause)}`),
        })) as Record<string, unknown>;
        const accessToken = typeof payload.access_token === "string" ? payload.access_token : null;
        if (!accessToken) {
          return yield* failed("Google token refresh did not return an access_token.");
        }
        const expiresIn =
          typeof payload.expires_in === "number" &&
          Number.isFinite(payload.expires_in) &&
          payload.expires_in > 0
            ? payload.expires_in
            : null;
        registerSecretValue(accessToken);
        latest.encryptedAccessToken = cipher.encrypt(accessToken);
        if (typeof payload.refresh_token === "string" && payload.refresh_token) {
          registerSecretValue(payload.refresh_token);
          latest.encryptedRefreshToken = cipher.encrypt(payload.refresh_token);
        }
        latest.expiresAt = expiresIn !== null ? isoFromMs(currentMs + expiresIn * 1_000) : null;
        latest.status = "connected";
        latest.lastError = null;
        yield* persist();
        changed();
        return accessToken;
      }),
    );
  });

  const resolveAccount = (
    app: OpenBotGoogleApp,
    accountId?: string,
    agentId?: string,
  ): Effect.Effect<StoredGoogleAccount, OpenBotChannelError> =>
    Effect.suspend(() => {
      const policy = agentId ? state.agentPolicies[agentId] : undefined;
      const candidates = state.accounts.filter((account) => {
        if (!account.apps.includes(app)) return false;
        if (accountId && account.id !== accountId && account.email !== accountId) return false;
        if (
          policy &&
          policy.allowedAccountIds.length > 0 &&
          !policy.allowedAccountIds.includes(account.id)
        ) {
          return false;
        }
        return true;
      });
      const chosen = candidates[0];
      if (!chosen) {
        return Effect.fail(
          notFound(
            `No connected Google account with ${app} access${accountId ? ` matching "${accountId}"` : ""}. Connect Google Apps in Settings.`,
          ),
        );
      }
      return Effect.succeed(chosen);
    });

  const googleApiRequest = Effect.fn("BotGoogleApps.apiRequest")(function* (input: {
    readonly app: OpenBotGoogleApp;
    readonly url: string;
    readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly body?: unknown;
    readonly rawBody?: string | Uint8Array;
    readonly contentType?: string;
    readonly calls?: number;
    readonly agentId?: string;
    readonly accountId?: string;
    readonly permission?: OpenBotGoogleAppPermission;
  }): Effect.fn.Return<
    | { readonly ok: true; readonly data: unknown; readonly accountId: string }
    | {
        readonly ok: false;
        readonly error: string;
        readonly stopCard: OpenBotGoogleAppsStopCard | null;
        readonly insufficientScope?: boolean;
      },
    OpenBotChannelError
  > {
    if (!isAllowedGoogleApiUrl(input.url)) {
      return yield* refused("Google Apps API URL must target https://*.googleapis.com.");
    }
    const account = yield* resolveAccount(input.app, input.accountId, input.agentId);
    const units = input.calls ?? 1;
    const metered = yield* take({
      app: input.app,
      calls: units,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.permission ? { permission: input.permission } : {}),
      accountId: account.id,
    });
    if (!metered.allowed) {
      return {
        ok: false,
        error: metered.refusalMessage ?? "Google Apps allowance reached.",
        stopCard: metered.stopCard,
      };
    }
    const refundQuota = () =>
      give({
        app: input.app,
        calls: units,
        ...(input.agentId ? { agentId: input.agentId } : {}),
      });
    const token = yield* decryptAccountAccessToken(account).pipe(Effect.tapError(refundQuota));
    const runWithToken = (accessToken: string) =>
      Effect.tryPromise({
        try: (signal) =>
          httpFetch(input.url, {
            method: input.method ?? "GET",
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_TIMEOUT_MS)]),
            headers: {
              Authorization: `Bearer ${accessToken}`,
              ...(input.contentType
                ? { "Content-Type": input.contentType }
                : input.body !== undefined
                  ? { "Content-Type": "application/json" }
                  : {}),
            },
            ...(input.rawBody !== undefined
              ? {
                  body:
                    typeof input.rawBody === "string" ? input.rawBody : Buffer.from(input.rawBody),
                }
              : input.body !== undefined
                ? { body: encodeUnknownJson(input.body) }
                : {}),
          }),
        catch: (cause) => failed(`Google API request failed: ${String(cause)}`),
      }).pipe(Effect.tapError(refundQuota));
    let response = yield* runWithToken(token);
    if (response.status === 401 && account.encryptedRefreshToken) {
      const refreshedToken = yield* decryptAccountAccessToken(account, {
        forceRefresh: true,
        failedToken: token,
      }).pipe(Effect.tapError(refundQuota));
      response = yield* runWithToken(refreshedToken);
    }
    const read = yield* Effect.tryPromise({
      try: () => readBoundedText(response, GMAIL_BODY_LIMIT),
      catch: () => ({ ok: false as const, tooLarge: false }),
    }).pipe(Effect.orElseSucceed(() => ({ ok: false as const, tooLarge: false })));
    const rawText = read.ok ? read.text : "";
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        yield* refundQuota();
      }
      if (isInsufficientScopeResponse(response.status, rawText)) {
        return {
          ok: false,
          insufficientScope: true,
          error: `Google ${input.app} requires additional permissions (insufficient_scope). Reconnect the Google account in Settings to grant the required scopes.`,
          stopCard: null,
        };
      }
      return {
        ok: false,
        error: `Google ${input.app} API returned HTTP ${response.status}${rawText ? `: ${rawText.slice(0, 300)}` : ""}`,
        stopCard: null,
      };
    }
    if (!read.ok) {
      return {
        ok: false,
        error: read.tooLarge
          ? "Google API response exceeded the 4 MB size limit."
          : "Could not read Google API response.",
        stopCard: null,
      };
    }
    let data: unknown = {};
    if (rawText.trim().length > 0) {
      data = yield* Effect.try({
        try: () => decodeUnknownJson(rawText),
        catch: () => ({ text: rawText }),
      }).pipe(Effect.orElseSucceed(() => ({ text: rawText })));
    }
    return { ok: true, data, accountId: account.id };
  });

  const completeOAuthLocked = Effect.fn("BotGoogleApps.completeOAuth")(function* (input: {
    readonly code: string;
    readonly state: string;
    readonly redirectUri?: string;
  }): Effect.fn.Return<OpenBotGoogleAppsSnapshot, OpenBotChannelError> {
    const currentMs = yield* nowMs;
    prunePendingOAuth(currentMs);
    const pending = pendingOAuth.get(input.state);
    if (!pending) {
      return yield* refused("Google OAuth state is invalid or has expired.");
    }
    pendingOAuth.delete(input.state);
    const clientId = yield* resolveGoogleClientId();
    if (!clientId) {
      return yield* refused("Google OAuth clientId is not configured.");
    }
    const clientSecret = state.oauth.encryptedClientSecret
      ? cipher.decrypt(state.oauth.encryptedClientSecret)
      : null;
    const redirectUri = input.redirectUri ?? pending.redirectUri;
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code: input.code,
      code_verifier: pending.codeVerifier,
      redirect_uri: redirectUri,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    });
    const tokenRes = yield* exchangeGoogleToken({
      clientId,
      clientSecret,
      form,
      apps: pending.apps,
    });
    if (!tokenRes.ok) {
      return yield* failed(`Google OAuth token exchange returned HTTP ${tokenRes.status}.`);
    }
    const tokenJson = (yield* Effect.tryPromise({
      try: () => tokenRes.json(),
      catch: (cause) => failed(`Invalid Google OAuth token JSON: ${String(cause)}`),
    })) as Record<string, unknown>;
    const accessToken = typeof tokenJson.access_token === "string" ? tokenJson.access_token : null;
    if (!accessToken) {
      return yield* failed("Google OAuth response did not include an access_token.");
    }
    registerSecretValue(accessToken);
    const refreshToken =
      typeof tokenJson.refresh_token === "string" ? tokenJson.refresh_token : null;
    if (refreshToken) registerSecretValue(refreshToken);
    const expiresIn =
      typeof tokenJson.expires_in === "number" &&
      Number.isFinite(tokenJson.expires_in) &&
      tokenJson.expires_in > 0
        ? tokenJson.expires_in
        : null;
    const grantedScopes =
      typeof tokenJson.scope === "string"
        ? tokenJson.scope.split(/\s+/u).filter((s) => s.length > 0)
        : [...pending.scopes];

    let resolvedEmail: string | null = null;
    let displayName: string | null = null;
    const userRes = yield* Effect.tryPromise({
      try: () =>
        httpFetch(GOOGLE_USERINFO_ENDPOINT, {
          headers: { Authorization: `Bearer ${accessToken}` },
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (userRes?.ok) {
      const userJson = (yield* Effect.tryPromise({
        try: () => userRes.json(),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null))) as Record<string, unknown> | null;
      if (typeof userJson?.email === "string" && userJson.email.trim().length > 0) {
        resolvedEmail = userJson.email.trim();
      }
      if (typeof userJson?.name === "string" && userJson.name.trim().length > 0) {
        displayName = userJson.name.trim();
      }
    }

    const email = resolvedEmail ?? "";
    const existing =
      resolvedEmail !== null
        ? state.accounts.find((a) => a.email.toLowerCase() === resolvedEmail.toLowerCase())
        : undefined;
    const id = existing?.id ?? `gapp-${yield* random.uuidV4()}`;
    const mergedApps = [...new Set<OpenBotGoogleApp>([...(existing?.apps ?? []), ...pending.apps])];
    const mergedScopes = [...new Set([...(existing?.scopes ?? []), ...grantedScopes])];
    const nextAccount: StoredGoogleAccount = {
      id,
      email,
      displayName: displayName ?? existing?.displayName ?? null,
      apps: mergedApps,
      scopes: mergedScopes,
      connectedAt: existing?.connectedAt ?? DateTime.formatIso(yield* DateTime.now),
      expiresAt: expiresIn !== null ? isoFromMs(currentMs + expiresIn * 1_000) : null,
      encryptedAccessToken: cipher.encrypt(accessToken),
      encryptedRefreshToken: refreshToken
        ? cipher.encrypt(refreshToken)
        : (existing?.encryptedRefreshToken ?? null),
      status: "connected",
      lastError: null,
    };
    state.accounts = [...state.accounts.filter((a) => a.id !== id), nextAccount];
    yield* persist();
    changed();
    if (options.onAudit) {
      yield* options
        .onAudit({
          actor: "owner",
          action: "googleApps.connect",
          target: `google-account:${email}`,
          summary: `Connected Google Apps account ${email} (${pending.apps.join(", ")})`,
          outcome: "succeeded",
        })
        .pipe(Effect.ignore);
    }
    return snapshotAt(currentMs);
  });

  const resolveDefaultOrigin = Effect.fn("BotGoogleApps.resolveDefaultOrigin")(function* () {
    if (options.resolveOrigin) {
      const candidate = options.resolveOrigin();
      const resolved = Effect.isEffect(candidate) ? yield* candidate : candidate;
      const trimmed = resolved.trim().replace(/\/+$/u, "");
      if (trimmed.length > 0) return trimmed;
    }
    const envOpenBotOrigin = yield* Config.option(Config.String("OPENBOT_PUBLIC_ORIGIN")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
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

  const action = Effect.fn("BotGoogleApps.action")(function* (
    input: OpenBotGoogleAppsAction,
  ): Effect.fn.Return<OpenBotGoogleAppsResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const currentMs = yield* nowMs;
        rollUsage(currentMs);

        switch (input._tag) {
          case "setOAuthConfig": {
            state.oauth.clientId = input.clientId?.trim() || null;
            if (input.clientSecret !== undefined) {
              const trimmedSecret = input.clientSecret?.trim() || null;
              if (trimmedSecret) registerSecretValue(trimmedSecret);
              state.oauth.encryptedClientSecret = trimmedSecret
                ? cipher.encrypt(trimmedSecret)
                : null;
            }
            if (input.redirectUri !== undefined) {
              state.oauth.redirectUri = input.redirectUri?.trim() || null;
            }
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshotAt(currentMs) };
          }
          case "startOAuth": {
            const clientId = yield* resolveGoogleClientId();
            if (!clientId) {
              return yield* refused(
                "Configure a Google OAuth Client ID before starting Google Apps sign-in.",
              );
            }
            const apps: OpenBotGoogleApp[] =
              input.apps.length > 0 ? [...new Set(input.apps)] : [...OPENBOT_GOOGLE_APPS];
            const redirectUri =
              input.redirectUri ??
              state.oauth.redirectUri ??
              `${yield* resolveDefaultOrigin()}${OPENBOT_GOOGLE_APPS_OAUTH_CALLBACK_PATH}`;
            const stateToken = (yield* random.uuidV4()).replaceAll("-", "");
            const codeVerifier = `${yield* random.uuidV4()}${yield* random.uuidV4()}`.replaceAll(
              "-",
              "",
            );
            const scopes = [
              "openid",
              "email",
              "profile",
              ...new Set(apps.flatMap((app) => GOOGLE_APP_SCOPES[app])),
            ];
            pendingOAuth.set(stateToken, {
              state: stateToken,
              codeVerifier,
              redirectUri,
              apps,
              scopes,
              expiresAt: currentMs + OAUTH_STATE_TTL_MS,
            });
            const codeChallenge = yield* base64UrlSha256(codeVerifier);
            const params = new URLSearchParams({
              client_id: clientId,
              redirect_uri: redirectUri,
              response_type: "code",
              scope: scopes.join(" "),
              access_type: "offline",
              prompt: "consent",
              state: stateToken,
              code_challenge: codeChallenge,
              code_challenge_method: "S256",
            });
            changed();
            return {
              _tag: "oauthStarted" as const,
              authUrl: `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`,
              state: stateToken,
              redirectUri,
              snapshot: snapshotAt(currentMs),
            };
          }
          case "completeOAuth": {
            const snap = yield* completeOAuthLocked({
              code: input.code,
              state: input.state,
              ...(input.redirectUri !== undefined ? { redirectUri: input.redirectUri } : {}),
            });
            return { _tag: "snapshot" as const, snapshot: snap };
          }
          case "connectToken": {
            const apps: OpenBotGoogleApp[] =
              input.apps.length > 0 ? [...new Set(input.apps)] : [...OPENBOT_GOOGLE_APPS];
            const scopes =
              input.scopes && input.scopes.length > 0
                ? [...input.scopes]
                : [...new Set(apps.flatMap((app) => GOOGLE_APP_SCOPES[app]))];
            const email = input.email.trim();
            const existing = state.accounts.find(
              (a) => a.email.toLowerCase() === email.toLowerCase(),
            );
            const id = existing?.id ?? `gapp-${yield* random.uuidV4()}`;
            registerSecretValue(input.accessToken);
            if (input.refreshToken) registerSecretValue(input.refreshToken);
            const mergedApps = [...new Set<OpenBotGoogleApp>([...(existing?.apps ?? []), ...apps])];
            const mergedScopes = [...new Set([...(existing?.scopes ?? []), ...scopes])];
            const nextAccount: StoredGoogleAccount = {
              id,
              email,
              displayName: input.displayName ?? existing?.displayName ?? null,
              apps: mergedApps,
              scopes: mergedScopes,
              connectedAt: existing?.connectedAt ?? DateTime.formatIso(yield* DateTime.now),
              expiresAt: input.expiresAt ?? null,
              encryptedAccessToken: cipher.encrypt(input.accessToken),
              encryptedRefreshToken:
                input.refreshToken != null
                  ? cipher.encrypt(input.refreshToken)
                  : (existing?.encryptedRefreshToken ?? null),
              status: "connected",
              lastError: null,
            };
            state.accounts = [...state.accounts.filter((a) => a.id !== id), nextAccount];
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshotAt(currentMs) };
          }
          case "disconnectAccount": {
            const before = state.accounts.length;
            state.accounts = state.accounts.filter((a) => a.id !== input.accountId);
            if (state.accounts.length === before) {
              return yield* notFound(`Google account ${input.accountId} was not found.`);
            }
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshotAt(currentMs) };
          }
          case "setLimit": {
            state.usage.limitCredits = input.limitCredits;
            if (state.usage.stopped === "limit") {
              state.usage.stopped = null;
              lastStopCard = null;
            }
            yield* persist();
            changed();
            const snap = snapshotAt(currentMs);
            return {
              _tag: "usage" as const,
              usage: snap.usage,
              stopCard: snap.stopCard,
              snapshot: snap,
            };
          }
          case "setDailyLimit": {
            state.usage.dailyLimit = input.dailyLimit;
            if (state.usage.dailyUsed < input.dailyLimit) {
              state.usage.dailyStopped = false;
              if (state.usage.stopped === null) {
                lastStopCard = null;
              }
            }
            yield* persist();
            changed();
            const snap = snapshotAt(currentMs);
            return {
              _tag: "usage" as const,
              usage: snap.usage,
              stopCard: snap.stopCard,
              snapshot: snap,
            };
          }
          case "setAgentPolicy": {
            state.agentPolicies[input.agentId] = {
              agentId: input.agentId,
              enabled: input.enabled,
              apps: { ...input.apps },
              dailyLimit: input.dailyLimit ?? null,
              allowedAccountIds: [...(input.allowedAccountIds ?? [])],
            };
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshotAt(currentMs) };
          }
          case "removeAgentPolicy": {
            delete state.agentPolicies[input.agentId];
            yield* persist();
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshotAt(currentMs) };
          }
          case "resetUsage": {
            state.usage.calls = emptyCalls();
            state.usage.paidCredits = 0;
            state.usage.stopped = null;
            state.usage.dailyUsed = 0;
            state.usage.dailyStopped = false;
            state.usage.perAgentCalls = {};
            state.usage.perAgentDaily = {};
            lastStopCard = null;
            yield* persist();
            changed();
            const snap = snapshotAt(currentMs);
            return {
              _tag: "usage" as const,
              usage: snap.usage,
              stopCard: snap.stopCard,
              snapshot: snap,
            };
          }
        }
      }),
    );
  });

  const handleOAuthCallback = Effect.fn("BotGoogleApps.handleOAuthCallback")(function* (input: {
    readonly code: string;
    readonly state: string;
    readonly redirectUri?: string;
  }) {
    return yield* lock.withPermit(completeOAuthLocked(input));
  });

  const gmailTokensForAgent = Effect.fn("BotGoogleApps.gmailTokensForAgent")(function* (
    agentId: string,
  ): Effect.fn.Return<readonly { readonly accountId: string; readonly token: string }[]> {
    const policy = state.agentPolicies[agentId];
    if (policy && (!policy.enabled || permissionRank(policy.apps.gmail) < permissionRank("read"))) {
      return [];
    }
    const allowedSet =
      policy && policy.allowedAccountIds.length > 0 ? new Set(policy.allowedAccountIds) : null;
    const candidates = state.accounts.filter(
      (account) =>
        (account.status === "connected" ||
          (account.status === "expired" && account.encryptedRefreshToken !== null)) &&
        account.apps.includes("gmail") &&
        (allowedSet === null || allowedSet.has(account.id)),
    );
    const out: Array<{ readonly accountId: string; readonly token: string }> = [];
    for (const account of candidates) {
      const token = yield* decryptAccountAccessToken(account).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (token) out.push({ accountId: account.id, token });
    }
    return out;
  });

  const validateDraftId = (rawDraftId: string): Effect.Effect<string, OpenBotChannelError> => {
    const trimmed = rawDraftId.trim();
    if (
      trimmed.length === 0 ||
      trimmed === "." ||
      trimmed === ".." ||
      trimmed.includes("/") ||
      trimmed.includes("\\")
    ) {
      return Effect.fail(refused("Invalid Gmail draft id."));
    }
    return Effect.succeed(trimmed);
  };

  const fetchGmailDraftWithRefresh = Effect.fn("BotGoogleApps.fetchGmailDraftWithRefresh")(
    function* (
      account: StoredGoogleAccount,
      url: string,
      token: string,
      errorMessage: string,
    ): Effect.fn.Return<Response, OpenBotChannelError> {
      const fetchWith = (accessToken: string) =>
        Effect.tryPromise({
          try: (signal) =>
            httpFetch(url, {
              method: "GET",
              redirect: "error",
              signal: AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_TIMEOUT_MS)]),
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: "application/json",
              },
            }),
          catch: () => failed(errorMessage),
        });
      const initial = yield* fetchWith(token);
      if (initial.status === 401 && account.encryptedRefreshToken) {
        const refreshed = yield* decryptAccountAccessToken(account, {
          forceRefresh: true,
          failedToken: token,
        }).pipe(Effect.orElseSucceed(() => null));
        if (refreshed) {
          return yield* fetchWith(refreshed);
        }
      }
      return initial;
    },
  );

  const findGmailDraft = Effect.fn("BotGoogleApps.findGmailDraft")(function* (input: {
    readonly draftId: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }): Effect.fn.Return<GmailDraftPreview | null, OpenBotChannelError> {
    const draftId = yield* validateDraftId(input.draftId);
    const accounts = input.accountId
      ? [yield* resolveAccount("gmail", input.accountId, input.agentId)]
      : state.accounts.filter((account) => {
          const policy = input.agentId ? state.agentPolicies[input.agentId] : undefined;
          if (
            policy &&
            (!policy.enabled ||
              permissionRank(policy.apps.gmail) < permissionRank("read") ||
              (policy.allowedAccountIds.length > 0 &&
                !policy.allowedAccountIds.includes(account.id)))
          ) {
            return false;
          }
          return (
            account.apps.includes("gmail") &&
            (account.status === "connected" ||
              (account.status === "expired" && account.encryptedRefreshToken !== null))
          );
        });
    const encodedId = encodeURIComponent(draftId);
    for (const account of accounts) {
      const token = yield* decryptAccountAccessToken(account).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (!token) continue;
      const response = yield* fetchGmailDraftWithRefresh(
        account,
        `${GMAIL_API_URL}/drafts/${encodedId}?format=full`,
        token,
        "Could not reach Gmail to preview draft.",
      );
      if (
        response.status === 404 ||
        response.status === 400 ||
        response.status === 401 ||
        response.status === 403
      ) {
        continue;
      }
      if (response.status !== 200) {
        return yield* failed(`Gmail returned HTTP ${response.status} while loading draft.`);
      }
      const read = yield* Effect.tryPromise({
        try: () => readBoundedText(response, GMAIL_BODY_LIMIT),
        catch: () => failed("Could not read Gmail draft."),
      }).pipe(Effect.orElseSucceed(() => ({ ok: false as const, tooLarge: false })));
      if (!read.ok) {
        return yield* refused(
          read.tooLarge
            ? "The Gmail draft is too large to preview."
            : "Could not read Gmail draft.",
        );
      }
      const parsed = yield* Effect.try({
        try: () => decodeUnknownJson(read.text),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!isRecord(parsed) || !isRecord(parsed.message) || typeof parsed.message.id !== "string") {
        return yield* refused("Unreadable Gmail draft response.");
      }
      const messageId = parsed.message.id;
      const message = parsed.message;
      const payload = isRecord(message.payload) ? (message.payload as RawGmailPart) : {};
      const headers = new Map<string, string>();
      for (const h of payload.headers ?? []) {
        if (typeof h?.name === "string" && typeof h?.value === "string") {
          headers.set(h.name.toLowerCase(), h.value);
        }
      }
      const attachments: string[] = [];
      const plain = extractGmailPartText(payload, "text/plain", attachments);
      const html = extractGmailPartText(payload, "text/html", []);
      const snippet = typeof message.snippet === "string" ? message.snippet : "";
      const full = (html === null ? (plain ?? snippet) : gmailHtmlToText(html))
        .replace(/\r\n/gu, "\n")
        .trim();
      const squashed = (s: string) => s.replace(/\s+/gu, " ").trim();
      const textBody =
        html !== null && plain !== null && squashed(plain) !== squashed(full)
          ? plain.replace(/\r\n/gu, "\n").trim()
          : "";
      const limit = textBody ? GMAIL_PREVIEW_PART_LIMIT : GMAIL_PREVIEW_BODY_LIMIT;
      return {
        draftId,
        messageId,
        accountId: account.id,
        from: headers.get("from") ?? "",
        to: headers.get("to") ?? "",
        cc: headers.get("cc") ?? "",
        bcc: headers.get("bcc") ?? "",
        subject: headers.get("subject") ?? "",
        body: full.slice(0, limit),
        textBody: textBody.slice(0, limit),
        bodyCut: full.length > limit || textBody.length > limit,
        attachments,
      };
    }
    return null;
  });

  const sendGmailDraft = Effect.fn("BotGoogleApps.sendGmailDraft")(function* (input: {
    readonly draft: GmailDraftPreview;
    readonly agentId?: string;
  }): Effect.fn.Return<
    | {
        readonly ok: true;
        readonly messageId: string;
        readonly threadId: string;
        readonly accountId: string;
      }
    | {
        readonly ok: false;
        readonly error: string;
        readonly stopCard: OpenBotGoogleAppsStopCard | null;
      },
    OpenBotChannelError
  > {
    const draftId = yield* validateDraftId(input.draft.draftId);
    const account = yield* resolveAccount("gmail", input.draft.accountId, input.agentId);
    const token = yield* decryptAccountAccessToken(account);
    const checkRes = yield* fetchGmailDraftWithRefresh(
      account,
      `${GMAIL_API_URL}/drafts/${encodeURIComponent(draftId)}?format=minimal`,
      token,
      "Could not verify Gmail draft before sending.",
    );
    if (checkRes.status !== 200 && checkRes.status !== 404) {
      return yield* failed(`Gmail returned HTTP ${checkRes.status} while checking draft.`);
    }
    let currentMessageId: string | undefined;
    if (checkRes.status === 200) {
      const read = yield* Effect.tryPromise({
        try: () => readBoundedText(checkRes, GMAIL_BODY_LIMIT),
        catch: () => failed("Could not read Gmail draft."),
      }).pipe(Effect.orElseSucceed(() => ({ ok: false as const, tooLarge: false })));
      if (read.ok) {
        const parsed = yield* Effect.try({
          try: () => decodeUnknownJson(read.text),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (isRecord(parsed) && isRecord(parsed.message) && typeof parsed.message.id === "string") {
          currentMessageId = parsed.message.id;
        }
      }
    }
    if (currentMessageId !== input.draft.messageId) {
      return yield* refused("The draft changed after you saw it, so OpenBot did not send it.");
    }
    const sent = yield* googleApiRequest({
      app: "gmail",
      method: "POST",
      url: `${GMAIL_API_URL}/drafts/send`,
      body: { id: draftId },
      calls: 1,
      permission: "write",
      accountId: account.id,
      ...(input.agentId ? { agentId: input.agentId } : {}),
    });
    if (!sent.ok) {
      return { ok: false, error: sent.error, stopCard: sent.stopCard };
    }
    const sentRecord = isRecord(sent.data) ? sent.data : {};
    return {
      ok: true,
      messageId: typeof sentRecord.id === "string" ? sentRecord.id : input.draft.messageId,
      threadId: typeof sentRecord.threadId === "string" ? sentRecord.threadId : "",
      accountId: sent.accountId,
    };
  });

  const gmailListDrafts = Effect.fn("BotGoogleApps.gmailListDrafts")(function* (input: {
    readonly maxResults?: number;
    readonly query?: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const params = new URLSearchParams({
      maxResults: String(input.maxResults ?? 20),
      ...(input.query ? { q: input.query } : {}),
    });
    return yield* googleApiRequest({
      app: "gmail",
      method: "GET",
      url: `${GMAIL_API_URL}/drafts?${params.toString()}`,
      calls: GOOGLE_APPS_SEARCH_CALLS,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const gmailUpdateDraft = Effect.fn("BotGoogleApps.gmailUpdateDraft")(function* (input: {
    readonly draftId: string;
    readonly raw: string;
    readonly threadId?: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    return yield* googleApiRequest({
      app: "gmail",
      method: "PUT",
      url: `${GMAIL_API_URL}/drafts/${encodeURIComponent(input.draftId)}`,
      body: {
        message: {
          raw: input.raw,
          ...(input.threadId ? { threadId: input.threadId } : {}),
        },
      },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const gmailDeleteDraft = Effect.fn("BotGoogleApps.gmailDeleteDraft")(function* (input: {
    readonly draftId: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    return yield* googleApiRequest({
      app: "gmail",
      method: "DELETE",
      url: `${GMAIL_API_URL}/drafts/${encodeURIComponent(input.draftId)}`,
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const calendarGetEvent = Effect.fn("BotGoogleApps.calendarGetEvent")(function* (input: {
    readonly calendarId?: string;
    readonly eventId: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const calId = encodeURIComponent(input.calendarId ?? "primary");
    const evId = encodeURIComponent(input.eventId);
    return yield* googleApiRequest({
      app: "calendar",
      method: "GET",
      url: `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${evId}`,
      calls: 1,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const calendarUpdateEvent = Effect.fn("BotGoogleApps.calendarUpdateEvent")(function* (input: {
    readonly calendarId?: string;
    readonly eventId: string;
    readonly patch: Record<string, unknown>;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const calId = encodeURIComponent(input.calendarId ?? "primary");
    const evId = encodeURIComponent(input.eventId);
    return yield* googleApiRequest({
      app: "calendar",
      method: "PATCH",
      url: `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${evId}`,
      body: input.patch,
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const calendarDeleteEvent = Effect.fn("BotGoogleApps.calendarDeleteEvent")(function* (input: {
    readonly calendarId?: string;
    readonly eventId: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const calId = encodeURIComponent(input.calendarId ?? "primary");
    const evId = encodeURIComponent(input.eventId);
    return yield* googleApiRequest({
      app: "calendar",
      method: "DELETE",
      url: `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${evId}`,
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const calendarFreeBusy = Effect.fn("BotGoogleApps.calendarFreeBusy")(function* (input: {
    readonly timeMin: string;
    readonly timeMax: string;
    readonly items: ReadonlyArray<string>;
    readonly timeZone?: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    return yield* googleApiRequest({
      app: "calendar",
      method: "POST",
      url: "https://www.googleapis.com/calendar/v3/freeBusy",
      body: {
        timeMin: input.timeMin,
        timeMax: input.timeMax,
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
        items: input.items.map((id) => ({ id })),
      },
      calls: 1,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const driveCreateFile = Effect.fn("BotGoogleApps.driveCreateFile")(function* (input: {
    readonly name: string;
    readonly mimeType?: string;
    readonly parents?: ReadonlyArray<string>;
    readonly description?: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    return yield* googleApiRequest({
      app: "drive",
      method: "POST",
      url: "https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink",
      body: {
        name: input.name,
        ...(input.mimeType ? { mimeType: input.mimeType } : {}),
        ...(input.parents && input.parents.length > 0 ? { parents: [...input.parents] } : {}),
        ...(input.description ? { description: input.description } : {}),
      },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const driveUploadFile = Effect.fn("BotGoogleApps.driveUploadFile")(function* (input: {
    readonly name: string;
    readonly content: string;
    readonly mimeType?: string;
    readonly parents?: ReadonlyArray<string>;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const boundary = `openbot_${(yield* random.uuidV4()).replaceAll("-", "")}`;
    const metadata = encodeUnknownJson({
      name: input.name,
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      ...(input.parents && input.parents.length > 0 ? { parents: [...input.parents] } : {}),
    });
    const contentType = input.mimeType ?? "text/plain";
    const multipart = [
      `--${boundary}`,
      "Content-Type: application/json; charset=UTF-8",
      "",
      metadata,
      `--${boundary}`,
      `Content-Type: ${contentType}`,
      "",
      input.content,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    return yield* googleApiRequest({
      app: "drive",
      method: "POST",
      url: "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink,size",
      rawBody: multipart,
      contentType: `multipart/related; boundary=${boundary}`,
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const driveExportFile = Effect.fn("BotGoogleApps.driveExportFile")(function* (input: {
    readonly fileId: string;
    readonly mimeType: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const fileId = encodeURIComponent(input.fileId);
    const params = new URLSearchParams({ mimeType: input.mimeType });
    return yield* googleApiRequest({
      app: "drive",
      method: "GET",
      url: `https://www.googleapis.com/drive/v3/files/${fileId}/export?${params.toString()}`,
      calls: 1,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const docsGetDocument = Effect.fn("BotGoogleApps.docsGetDocument")(function* (input: {
    readonly documentId: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const documentId = encodeURIComponent(input.documentId);
    return yield* googleApiRequest({
      app: "docs",
      method: "GET",
      url: `https://docs.googleapis.com/v1/documents/${documentId}`,
      calls: 1,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const docsCreateDocument = Effect.fn("BotGoogleApps.docsCreateDocument")(function* (input: {
    readonly title: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    return yield* googleApiRequest({
      app: "docs",
      method: "POST",
      url: "https://docs.googleapis.com/v1/documents",
      body: { title: input.title },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const docsAppendDocument = Effect.fn("BotGoogleApps.docsAppendDocument")(function* (input: {
    readonly documentId: string;
    readonly text: string;
    readonly segmentId?: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const documentId = encodeURIComponent(input.documentId);
    return yield* googleApiRequest({
      app: "docs",
      method: "POST",
      url: `https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`,
      body: {
        requests: [
          {
            insertText: {
              text: input.text,
              endOfSegmentLocation: input.segmentId ? { segmentId: input.segmentId } : {},
            },
          },
        ],
      },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const docsBatchUpdate = Effect.fn("BotGoogleApps.docsBatchUpdate")(function* (input: {
    readonly documentId: string;
    readonly requests: ReadonlyArray<Record<string, unknown>>;
    readonly writeControl?: Record<string, unknown>;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const documentId = encodeURIComponent(input.documentId);
    return yield* googleApiRequest({
      app: "docs",
      method: "POST",
      url: `https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`,
      body: {
        requests: [...input.requests],
        ...(input.writeControl ? { writeControl: input.writeControl } : {}),
      },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const sheetsGetSpreadsheet = Effect.fn("BotGoogleApps.sheetsGetSpreadsheet")(function* (input: {
    readonly spreadsheetId: string;
    readonly ranges?: ReadonlyArray<string>;
    readonly includeGridData?: boolean;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const spreadsheetId = encodeURIComponent(input.spreadsheetId);
    const params = new URLSearchParams();
    for (const range of input.ranges ?? []) {
      params.append("ranges", range);
    }
    if (input.includeGridData !== undefined) {
      params.set("includeGridData", String(input.includeGridData));
    }
    const qs = params.toString();
    return yield* googleApiRequest({
      app: "sheets",
      method: "GET",
      url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}${qs ? `?${qs}` : ""}`,
      calls: 1,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const sheetsReadRange = Effect.fn("BotGoogleApps.sheetsReadRange")(function* (input: {
    readonly spreadsheetId: string;
    readonly range: string;
    readonly valueRenderOption?: "FORMATTED_VALUE" | "UNFORMATTED_VALUE" | "FORMULA";
    readonly majorDimension?: "ROWS" | "COLUMNS";
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const spreadsheetId = encodeURIComponent(input.spreadsheetId);
    const range = encodeURIComponent(input.range);
    const params = new URLSearchParams();
    if (input.valueRenderOption) params.set("valueRenderOption", input.valueRenderOption);
    if (input.majorDimension) params.set("majorDimension", input.majorDimension);
    const qs = params.toString();
    return yield* googleApiRequest({
      app: "sheets",
      method: "GET",
      url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}${qs ? `?${qs}` : ""}`,
      calls: 1,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const sheetsWriteRange = Effect.fn("BotGoogleApps.sheetsWriteRange")(function* (input: {
    readonly spreadsheetId: string;
    readonly range: string;
    readonly values: ReadonlyArray<ReadonlyArray<unknown>>;
    readonly valueInputOption?: "RAW" | "USER_ENTERED";
    readonly majorDimension?: "ROWS" | "COLUMNS";
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const spreadsheetId = encodeURIComponent(input.spreadsheetId);
    const range = encodeURIComponent(input.range);
    const params = new URLSearchParams({
      valueInputOption: input.valueInputOption ?? "USER_ENTERED",
    });
    return yield* googleApiRequest({
      app: "sheets",
      method: "PUT",
      url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}?${params.toString()}`,
      body: {
        range: input.range,
        ...(input.majorDimension ? { majorDimension: input.majorDimension } : {}),
        values: input.values.map((row) => [...row]),
      },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const sheetsAppendRows = Effect.fn("BotGoogleApps.sheetsAppendRows")(function* (input: {
    readonly spreadsheetId: string;
    readonly range: string;
    readonly values: ReadonlyArray<ReadonlyArray<unknown>>;
    readonly valueInputOption?: "RAW" | "USER_ENTERED";
    readonly insertDataOption?: "OVERWRITE" | "INSERT_ROWS";
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const spreadsheetId = encodeURIComponent(input.spreadsheetId);
    const range = encodeURIComponent(input.range);
    const params = new URLSearchParams({
      valueInputOption: input.valueInputOption ?? "USER_ENTERED",
      ...(input.insertDataOption ? { insertDataOption: input.insertDataOption } : {}),
    });
    return yield* googleApiRequest({
      app: "sheets",
      method: "POST",
      url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}:append?${params.toString()}`,
      body: {
        values: input.values.map((row) => [...row]),
      },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const sheetsCreateSpreadsheet = Effect.fn("BotGoogleApps.sheetsCreateSpreadsheet")(
    function* (input: {
      readonly title: string;
      readonly sheets?: ReadonlyArray<string>;
      readonly agentId?: string;
      readonly accountId?: string;
    }) {
      return yield* googleApiRequest({
        app: "sheets",
        method: "POST",
        url: "https://sheets.googleapis.com/v4/spreadsheets",
        body: {
          properties: { title: input.title },
          ...(input.sheets && input.sheets.length > 0
            ? { sheets: input.sheets.map((title) => ({ properties: { title } })) }
            : {}),
        },
        calls: 1,
        permission: "write",
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(input.accountId ? { accountId: input.accountId } : {}),
      });
    },
  );

  const slidesGetPresentation = Effect.fn("BotGoogleApps.slidesGetPresentation")(function* (input: {
    readonly presentationId: string;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const presentationId = encodeURIComponent(input.presentationId);
    return yield* googleApiRequest({
      app: "slides",
      method: "GET",
      url: `https://slides.googleapis.com/v1/presentations/${presentationId}`,
      calls: 1,
      permission: "read",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  const slidesCreatePresentation = Effect.fn("BotGoogleApps.slidesCreatePresentation")(
    function* (input: {
      readonly title: string;
      readonly agentId?: string;
      readonly accountId?: string;
    }) {
      return yield* googleApiRequest({
        app: "slides",
        method: "POST",
        url: "https://slides.googleapis.com/v1/presentations",
        body: { title: input.title },
        calls: 1,
        permission: "write",
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(input.accountId ? { accountId: input.accountId } : {}),
      });
    },
  );

  const slidesBatchUpdate = Effect.fn("BotGoogleApps.slidesBatchUpdate")(function* (input: {
    readonly presentationId: string;
    readonly requests: ReadonlyArray<Record<string, unknown>>;
    readonly writeControl?: Record<string, unknown>;
    readonly agentId?: string;
    readonly accountId?: string;
  }) {
    const presentationId = encodeURIComponent(input.presentationId);
    return yield* googleApiRequest({
      app: "slides",
      method: "POST",
      url: `https://slides.googleapis.com/v1/presentations/${presentationId}:batchUpdate`,
      body: {
        requests: [...input.requests],
        ...(input.writeControl ? { writeControl: input.writeControl } : {}),
      },
      calls: 1,
      permission: "write",
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.accountId ? { accountId: input.accountId } : {}),
    });
  });

  return {
    snapshot,
    usage: () => usageView(options.now ? options.now() : clock.currentTimeMillisUnsafe()),
    action,
    take,
    give,
    googleApiRequest,
    docsGetDocument,
    docsCreateDocument,
    docsAppendDocument,
    docsBatchUpdate,
    sheetsGetSpreadsheet,
    sheetsReadRange,
    sheetsWriteRange,
    sheetsAppendRows,
    sheetsCreateSpreadsheet,
    slidesGetPresentation,
    slidesCreatePresentation,
    slidesBatchUpdate,
    findGmailDraft,
    sendGmailDraft,
    gmailListDrafts,
    gmailUpdateDraft,
    gmailDeleteDraft,
    calendarGetEvent,
    calendarUpdateEvent,
    calendarDeleteEvent,
    calendarFreeBusy,
    driveCreateFile,
    driveUploadFile,
    driveExportFile,
    handleOAuthCallback,
    gmailTokensForAgent,
  };
});

export type BotGoogleApps = Effect.Success<ReturnType<typeof makeBotGoogleApps>>;
