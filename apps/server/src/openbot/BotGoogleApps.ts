import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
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
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { routineCipher } from "./routineCipher.ts";

export const OPENBOT_GOOGLE_APPS_OAUTH_CALLBACK_PATH = "/api/openbot/google-apps/oauth/callback";
export const GOOGLE_APPS_FREE_CALLS = 5_000;
const GOOGLE_APPS_CALLS_PER_CREDIT = 50;
export const GOOGLE_APPS_SEARCH_CALLS = 10;
const GOOGLE_APPS_DEFAULT_LIMIT = 5_000;
const GOOGLE_APPS_LIMIT_MAX = 100_000;
const GOOGLE_APPS_DEFAULT_DAILY_LIMIT = 1_000;

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";
const OAUTH_STATE_TTL_MS = 10 * 60_000;

const GOOGLE_SCOPE_PREFIX = "https://www.googleapis.com/auth/";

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

export interface BotGoogleAppsOptions {
  readonly httpFetch?: typeof fetch;
  readonly now?: () => number;
  readonly resolveOrigin?: () => Effect.Effect<string> | string;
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
const dayKey = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms)).slice(0, 10);
const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

function googleAppsMonthEndMs(month: string): number {
  const [year, monthNumber] = month.split("-").map(Number);
  return Date.UTC(year ?? 1970, monthNumber ?? 1, 1);
}

const callTotal = (calls: OpenBotGoogleAppCalls): number =>
  calls.gmail + calls.calendar + calls.drive + calls.docs + calls.sheets + calls.slides;

const allowanceFor = (paidCredits: number): number =>
  GOOGLE_APPS_FREE_CALLS + paidCredits * GOOGLE_APPS_CALLS_PER_CREDIT;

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
  let lastStopCard: OpenBotGoogleAppsStopCard | null = null;
  const pendingOAuth = new Map<string, PendingOAuthSession>();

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
      state.usage.perAgentDaily = {};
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
      stopped: state.usage.stopped,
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
        clientId: state.oauth.clientId,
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
      callsUsed: callTotal(state.usage.calls),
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
        if (state.usage.dailyUsed + calls > state.usage.dailyLimit) {
          const message = `Google Apps daily limit reached (${state.usage.dailyUsed}/${state.usage.dailyLimit} calls today).`;
          const stopCard = makeStopCard("limit", input.app, message);
          state.usage.stopped = "limit";
          lastStopCard = stopCard;
          yield* persist();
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
              changed();
              return { allowed: false, stopCard, refusalMessage: message };
            }
          }
        }

        const totalAfter = callTotal(state.usage.calls) + calls;
        const maxAllowed =
          state.usage.limitCredits === null
            ? Number.MAX_SAFE_INTEGER
            : allowanceFor(state.usage.limitCredits);
        if (totalAfter > maxAllowed) {
          const message = `Monthly Google Apps allowance reached (${callTotal(state.usage.calls)}/${maxAllowed} calls this month). Raise the monthly limit in Settings to continue.`;
          const stopCard = makeStopCard("limit", input.app, message);
          state.usage.stopped = "limit";
          lastStopCard = stopCard;
          yield* persist();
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
            changed();
            return { allowed: false, stopCard, refusalMessage: message };
          }
          state.usage.paidCredits = Math.max(state.usage.paidCredits, neededCredits);
        }

        state.usage.calls[input.app] += calls;
        state.usage.dailyUsed += calls;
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
        state.usage.dailyUsed = Math.max(0, state.usage.dailyUsed - calls);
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
        if (!latest.encryptedRefreshToken || !state.oauth.clientId) {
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
          client_id: state.oauth.clientId,
          refresh_token: refreshToken,
          ...(clientSecret ? { client_secret: clientSecret } : {}),
        });
        const response = yield* Effect.tryPromise({
          try: () =>
            httpFetch(GOOGLE_TOKEN_ENDPOINT, {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: form.toString(),
            }),
          catch: (cause) => failed(`Google token refresh failed: ${String(cause)}`),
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
        latest.encryptedAccessToken = cipher.encrypt(accessToken);
        if (typeof payload.refresh_token === "string" && payload.refresh_token) {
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
        try: () =>
          httpFetch(input.url, {
            method: input.method ?? "GET",
            redirect: "error",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              ...(input.body !== undefined ? { "Content-Type": "application/json" } : {}),
            },
            ...(input.body !== undefined ? { body: encodeUnknownJson(input.body) } : {}),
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
    const rawText = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => "",
    }).pipe(Effect.orElseSucceed(() => ""));
    if (!response.ok) {
      if (response.status >= 500) {
        yield* give({
          app: input.app,
          calls: units,
          ...(input.agentId ? { agentId: input.agentId } : {}),
        });
      }
      return {
        ok: false,
        error: `Google ${input.app} API returned HTTP ${response.status}${rawText ? `: ${rawText.slice(0, 300)}` : ""}`,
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
    if (!state.oauth.clientId) {
      return yield* refused("Google OAuth clientId is not configured.");
    }
    const clientSecret = state.oauth.encryptedClientSecret
      ? cipher.decrypt(state.oauth.encryptedClientSecret)
      : null;
    const redirectUri = input.redirectUri ?? pending.redirectUri;
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: state.oauth.clientId,
      code: input.code,
      code_verifier: pending.codeVerifier,
      redirect_uri: redirectUri,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    });
    const tokenRes = yield* Effect.tryPromise({
      try: () =>
        httpFetch(GOOGLE_TOKEN_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
        }),
      catch: (cause) => failed(`Google OAuth token exchange failed: ${String(cause)}`),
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
    const refreshToken =
      typeof tokenJson.refresh_token === "string" ? tokenJson.refresh_token : null;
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
              state.oauth.encryptedClientSecret = input.clientSecret?.trim()
                ? cipher.encrypt(input.clientSecret.trim())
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
            if (!state.oauth.clientId) {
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
              client_id: state.oauth.clientId,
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
            const nextAccount: StoredGoogleAccount = {
              id,
              email,
              displayName: input.displayName ?? existing?.displayName ?? null,
              apps,
              scopes,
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
            if (state.usage.stopped === "limit" && state.usage.dailyUsed < input.dailyLimit) {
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
        account.status === "connected" &&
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
    handleOAuthCallback,
    gmailTokensForAgent,
  };
});

export type BotGoogleApps = Effect.Success<ReturnType<typeof makeBotGoogleApps>>;
