// oxlint-disable effecttsgo/node-builtin-import -- HMAC signature verification requires node:crypto timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import {
  OPENBOT_MAX_GITHUB_ACCOUNTS,
  OpenBotChannelError,
  type OpenBotGitHubAccount,
  type OpenBotGitHubAction,
  type OpenBotGitHubRepository,
  type OpenBotGitHubSnapshot,
} from "@t3tools/contracts";
import {
  createGitHubRest,
  GitHubDeviceFlowError,
  pollGitHubDeviceToken,
  redactSecrets,
  refreshGitHubToken,
  requestGitHubDeviceCode,
  type GitHubDeviceCode,
  type WorkflowGitHubApi,
} from "@t3tools/openbot-vendor";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const OPENBOT_GITHUB_WEBHOOK_PATH = "/api/openbot/github/webhook";

export const OPENBOT_GITHUB_TRIGGER_EVENTS = [
  "issue.opened",
  "issue.closed",
  "issue.labeled",
  "pr.opened",
  "pr.updated",
  "pr.reviewRequested",
  "pr.reviewSubmitted",
  "pr.checksFailed",
  "pr.merged",
  "comment",
  "mention",
  "assigned",
] as const;

export const DEFAULT_GITHUB_DEVICE_CLIENT_ID = "Iv23lik5pzHz70cb0RUL";
export const DEFAULT_GITHUB_APP_SLUG = "openbotgit";
export const MAX_GITHUB_ENVELOPE_BYTES = 256 * 1024;
export const REFRESH_MARGIN_MS = 10 * 60_000;
export const REFRESH_CHECK_MS = 60_000;

const GITHUB_DEVICE_CLIENT_ID_PATTERN = /^[A-Za-z0-9.]+$/u;
const GITHUB_APP_SLUG_PATTERN = /^[a-z0-9-]+$/u;
const GIT_CREDENTIAL_KEY = "credential.https://github.com.helper";
const GIT_USE_HTTP_PATH_KEY = "credential.https://github.com.useHttpPath";
const MAX_REPO_PAGES = 5;
const ATTACHMENT_REDIRECT_LIMIT = 3;
const GITHUB_REQUEST_TIMEOUT_MS = 30_000;
const BOT_TOKEN_RENEW_MARGIN_MS = 10 * 60_000;
const BOT_TOKEN_RETRY_MS = 15 * 60_000;
const BOT_TOKEN_EMPTY_RETRY_MS = 60 * 60_000;
const MIN_REGISTERED_SECRET_LENGTH = 8;

const SAFE_MIRROR_HOSTS = new Set([
  "cdn.discordapp.com",
  "media.discordapp.net",
  "files.slack.com",
  "api.telegram.org",
  "github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "private-user-images.githubusercontent.com",
  "user-images.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

const SAFE_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u;

const registeredGitHubSecrets = new Set<string>();
let registeredGitHubSecretPattern: RegExp | null = null;
let globalRegisterSecretHook: ((value: string) => void) | null = null;

const rebuildGitHubSecretPattern = (): void => {
  const values = [...registeredGitHubSecrets]
    .filter((value) => value.length > 0)
    .toSorted((left, right) => right.length - left.length);
  if (values.length === 0) {
    registeredGitHubSecretPattern = null;
    return;
  }
  const escaped = values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  registeredGitHubSecretPattern = new RegExp(escaped.join("|"), "gu");
};

export const setGlobalGitHubSecretRegistrar = (
  registrar: ((value: string) => void) | null,
): void => {
  globalRegisterSecretHook = registrar;
  if (registrar) {
    for (const value of registeredGitHubSecrets) {
      registrar(value);
    }
  }
};

export const registerGitHubSecretValue = (
  value: string | null | undefined,
  extraRegistrar?: (value: string) => void,
): void => {
  if (!value || value.length < MIN_REGISTERED_SECRET_LENGTH) return;
  const beforeSize = registeredGitHubSecrets.size;
  registeredGitHubSecrets.add(value);
  const jsonEscaped = JSON.stringify(value).slice(1, -1);
  if (jsonEscaped) registeredGitHubSecrets.add(jsonEscaped);
  try {
    const encoded = encodeURIComponent(value);
    if (encoded) registeredGitHubSecrets.add(encoded);
  } catch {
    // Ignore malformed surrogate sequences during URI encoding.
  }
  if (registeredGitHubSecrets.size !== beforeSize) {
    rebuildGitHubSecretPattern();
  }
  extraRegistrar?.(value);
  globalRegisterSecretHook?.(value);
};

export const redactGitHubSecrets = (text: string): string => {
  let out = text;
  if (registeredGitHubSecretPattern) {
    registeredGitHubSecretPattern.lastIndex = 0;
    out = out.replace(registeredGitHubSecretPattern, "[redacted]");
  }
  return redactSecrets(out);
};

export interface GitHubAppConfig {
  readonly clientId: string;
  readonly slug: string;
}

export const resolveGitHubAppConfig = (
  env: NodeJS.ProcessEnv = process.env,
): GitHubAppConfig | null => {
  const clientId = env.OPENBOT_GITHUB_CLIENT_ID?.trim() || DEFAULT_GITHUB_DEVICE_CLIENT_ID;
  const slug = env.OPENBOT_GITHUB_APP_SLUG?.trim() || DEFAULT_GITHUB_APP_SLUG;
  if (!GITHUB_DEVICE_CLIENT_ID_PATTERN.test(clientId) || !GITHUB_APP_SLUG_PATTERN.test(slug)) {
    return null;
  }
  return { clientId, slug };
};

export const resolveGitHubDeviceClientId = (
  override?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null => {
  const candidate =
    override?.trim() || env.OPENBOT_GITHUB_CLIENT_ID?.trim() || DEFAULT_GITHUB_DEVICE_CLIENT_ID;
  return GITHUB_DEVICE_CLIENT_ID_PATTERN.test(candidate) ? candidate : null;
};

export interface GitHubBotToken {
  readonly token: string;
  readonly expiresAt: number;
}

export interface GitHubBotTokensOptions {
  readonly apiUrl: string;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  readonly registerSecretValue?: (value: string) => void;
}

interface ParsedBotInstallation {
  readonly installationId: number;
  readonly account: string;
  readonly token: string;
  readonly expiresAt: string;
  readonly repositories: ReadonlyArray<string>;
}

const parseBotInstallations = (raw: unknown): ReadonlyArray<ParsedBotInstallation> | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const installations = (raw as { installations?: unknown }).installations;
  if (!Array.isArray(installations)) return null;
  const parsed: ParsedBotInstallation[] = [];
  for (const item of installations) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.installationId !== "number" ||
      !Number.isFinite(rec.installationId) ||
      typeof rec.account !== "string" ||
      typeof rec.token !== "string" ||
      rec.token.length === 0 ||
      typeof rec.expiresAt !== "string" ||
      !Array.isArray(rec.repositories)
    ) {
      return null;
    }
    const repos: string[] = [];
    for (const repo of rec.repositories) {
      if (typeof repo !== "string" || repo.length === 0) return null;
      repos.push(repo);
    }
    parsed.push({
      installationId: rec.installationId,
      account: rec.account,
      token: rec.token,
      expiresAt: rec.expiresAt,
      repositories: repos,
    });
  }
  return parsed;
};

/**
 * Caches and renews short-lived GitHub App installation tokens from OpenBot's relay endpoint
 * (`/v1/github/installation-tokens`), matching OpenBot's `src/main/github-bot-tokens.ts` 1:1.
 */
export class GitHubBotTokens {
  readonly #apiUrl: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #registerSecret: ((value: string) => void) | undefined;
  #byRepository = new Map<string, GitHubBotToken>();
  #owners: ReadonlySet<string> = new Set();
  #nextAt = 0;
  #epoch = 0;
  #invalidations = 0;

  constructor(options: GitHubBotTokensOptions) {
    this.#apiUrl = options.apiUrl;
    this.#fetch = options.fetch;
    this.#now = options.now;
    this.#registerSecret = options.registerSecretValue;
  }

  forRepository(owner: string, name: string): string | null {
    const entry = this.#byRepository.get(`${owner}/${name}`.toLowerCase());
    return entry && entry.expiresAt > this.#now() ? entry.token : null;
  }

  entries(): Array<[repository: string, token: string]> {
    const now = this.#now();
    return [...this.#byRepository]
      .filter(([, entry]) => entry.expiresAt > now)
      .map(([repository, entry]) => [repository, entry.token]);
  }

  reachesOwner(owner: string): boolean {
    return this.#owners.has(owner.toLowerCase());
  }

  owners(): readonly string[] {
    return [...this.#owners];
  }

  due(): boolean {
    return this.#now() >= this.#nextAt;
  }

  invalidate(): void {
    this.#nextAt = 0;
    this.#invalidations += 1;
  }

  clear(): void {
    this.#byRepository = new Map();
    this.#owners = new Set();
    this.#nextAt = 0;
    this.#epoch += 1;
  }

  readonly renew = Effect.fn("GitHubBotTokens.renew")(function* (
    this: GitHubBotTokens,
    userToken: string,
    signal?: AbortSignal,
  ): Effect.fn.Return<boolean> {
    const epoch = this.#epoch;
    const invalidations = this.#invalidations;
    let refused = false;
    const url = URL.parse("/v1/github/installation-tokens", this.#apiUrl)?.toString();
    if (!url) {
      this.#nextAt = this.#now() + BOT_TOKEN_EMPTY_RETRY_MS;
      return false;
    }

    const outcome = yield* Effect.tryPromise({
      try: async (fiberSignal) => {
        const timeout = AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS);
        const combinedSignal = signal
          ? AbortSignal.any([signal, fiberSignal, timeout])
          : AbortSignal.any([fiberSignal, timeout]);
        const response = await this.#fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${userToken}`, Accept: "application/json" },
          signal: combinedSignal,
        });
        if (response.status === 503) {
          await response.body?.cancel().catch(() => {});
          return { kind: "unavailable" as const };
        }
        if (response.status === 401) {
          await response.body?.cancel().catch(() => {});
          return { kind: "refused" as const };
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw new Error(`HTTP ${response.status}`);
        }
        const json: unknown = await response.json();
        const installations = parseBotInstallations(json);
        if (!installations) {
          throw new Error("Invalid installation token payload.");
        }
        return { kind: "ok" as const, installations };
      },
      catch: (cause) =>
        new BotTokenRenewError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(Effect.result);

    if (epoch !== this.#epoch) return false;

    if (Result.isFailure(outcome)) {
      if (!signal?.aborted) {
        const now = this.#now();
        const expiries = [...this.#byRepository.values()]
          .map((entry) => entry.expiresAt)
          .filter((at) => at > now);
        this.#nextAt = Math.min(now + BOT_TOKEN_RETRY_MS, ...expiries);
      }
      if (invalidations !== this.#invalidations) this.#nextAt = 0;
      return false;
    }

    const result = outcome.success;
    if (result.kind === "unavailable") {
      this.#byRepository = new Map();
      this.#nextAt = this.#now() + BOT_TOKEN_RETRY_MS;
    } else if (result.kind === "refused") {
      refused = true;
      const now = this.#now();
      const expiries = [...this.#byRepository.values()]
        .map((entry) => entry.expiresAt)
        .filter((at) => at > now);
      this.#nextAt = Math.min(now + BOT_TOKEN_RETRY_MS, ...expiries);
    } else {
      const next = new Map<string, GitHubBotToken>();
      for (const installation of result.installations) {
        const expiresAt = Date.parse(installation.expiresAt);
        if (!Number.isFinite(expiresAt)) continue;
        registerGitHubSecretValue(installation.token, this.#registerSecret);
        for (const repository of installation.repositories) {
          next.set(repository.toLowerCase(), { token: installation.token, expiresAt });
        }
      }
      this.#byRepository = next;
      this.#owners = new Set(
        result.installations.map((installation) => installation.account.toLowerCase()),
      );
      const firstExpiry = Math.min(...[...next.values()].map((entry) => entry.expiresAt));
      this.#nextAt =
        next.size > 0
          ? firstExpiry - BOT_TOKEN_RENEW_MARGIN_MS
          : this.#now() + BOT_TOKEN_EMPTY_RETRY_MS;
    }

    if (invalidations !== this.#invalidations) this.#nextAt = 0;
    return refused;
  });
}

interface StoredGitHubRepository extends OpenBotGitHubRepository {
  readonly canWrite?: boolean | undefined;
}

interface StoredGitHubAccount {
  readonly userId?: number | null | undefined;
  readonly token: string;
  readonly refreshToken?: string | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly refreshTokenExpiresAt?: string | null | undefined;
  readonly clientId?: string | null | undefined;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly state: "connected" | "expired";
  readonly repositories: ReadonlyArray<StoredGitHubRepository>;
}

interface StoredGitHubRecord {
  // Legacy top-level fields mirror the default account for backward compatibility.
  readonly token: string;
  readonly refreshToken?: string | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly refreshTokenExpiresAt?: string | null | undefined;
  readonly clientId?: string | null | undefined;
  readonly webhookSecret: string | null;
  readonly login: string;
  readonly userId?: number | null | undefined;
  readonly avatarUrl: string | null;
  readonly repositories: ReadonlyArray<StoredGitHubRepository>;
  readonly defaultLogin?: string | undefined;
  readonly defaultUserId?: number | null | undefined;
  readonly accounts?: ReadonlyArray<StoredGitHubAccount> | undefined;
  readonly agentRepos?: Readonly<Record<string, ReadonlyArray<string>>> | undefined;
}

export interface GitHubRepositoryLabelOption {
  readonly name: string;
  readonly color: string;
}

export interface GitHubRepositoryOptions {
  readonly labels: ReadonlyArray<GitHubRepositoryLabelOption>;
  readonly people: ReadonlyArray<string>;
}

export type BotGitHubSnapshot = OpenBotGitHubSnapshot & {
  readonly available: boolean;
  readonly installUrl: string | null;
  readonly revokeUrl: string | null;
};

export type GitHubAccessChangeEvent =
  | { readonly kind: "disconnected" }
  | { readonly kind: "agentRepos"; readonly agentId: string }
  | { readonly kind: "accountRemoved"; readonly login: string; readonly accountKey: string }
  | { readonly kind: "accountExpired"; readonly login: string; readonly accountKey: string }
  | { readonly kind: "tokenChanged"; readonly login: string; readonly accountKey: string }
  | { readonly kind: "botTokensChanged" };

export interface BotGitHubOptions {
  readonly apiUrl?: string | null | undefined;
  readonly now?: () => number;
  readonly env?: NodeJS.ProcessEnv;
  readonly refreshCheckIntervalMs?: number;
  readonly registerSecretValue?: (value: string) => void;
}

const resolveGitHubApiUrl = (apiPath: string): string | null => {
  const trimmed = apiPath.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//iu.test(trimmed)) {
    const parsed = URL.parse(trimmed);
    if (!parsed || parsed.origin !== "https://api.github.com") return null;
    return parsed.href;
  }
  const normalizedPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const parsed = URL.parse(normalizedPath, "https://api.github.com");
  if (!parsed || parsed.origin !== "https://api.github.com") return null;
  return parsed.href;
};

const readResponseBytesCapped = async (
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> => {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return buf.byteLength > 0 && buf.byteLength <= maxBytes ? buf : null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const githubHeaders = (token: string) => ({
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "User-Agent": "T3Code-OpenBot",
  "X-GitHub-Api-Version": "2022-11-28",
});

const verifyGitHubWebhookSignature = (
  secret: string,
  body: Uint8Array,
  signatureHeader: string | undefined,
): boolean => {
  if (!secret || !signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const expected = `sha256=${NodeCrypto.createHmac("sha256", secret).update(body).digest("hex")}`;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signatureHeader, "utf8");
  return a.length === b.length && NodeCrypto.timingSafeEqual(a, b);
};

const makeDeviceFlowController = () => new AbortController();

const invokeListeners = <T>(listeners: ReadonlySet<(arg: T) => void>, arg: T): void => {
  for (const listener of listeners) {
    try {
      listener(arg);
    } catch {
      // Listener errors must never disrupt GitHub state transitions.
    }
  }
};

const parseValidUserId = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? raw : null;

const accountKeyOf = (account: Pick<StoredGitHubAccount, "userId" | "login">): string =>
  account.userId != null ? `id:${account.userId}` : `login:${account.login.toLowerCase()}`;

const sameAccount = (
  left: Pick<StoredGitHubAccount, "userId" | "login">,
  right: Pick<StoredGitHubAccount, "userId" | "login">,
): boolean => {
  if (left.userId != null && right.userId != null) {
    return left.userId === right.userId;
  }
  return left.login.toLowerCase() === right.login.toLowerCase();
};

const parseExpiresAtMs = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const formatEpochIso = (ms: number | null | undefined): string | null =>
  ms != null && Number.isFinite(ms) ? DateTime.formatIso(DateTime.makeUnsafe(ms)) : null;

const parseRepos = (raw: unknown): StoredGitHubRepository[] =>
  Array.isArray(raw)
    ? raw
        .filter(
          (repo): repo is StoredGitHubRepository =>
            repo != null &&
            typeof repo === "object" &&
            typeof (repo as { fullName?: unknown }).fullName === "string" &&
            typeof (repo as { private?: unknown }).private === "boolean",
        )
        .map((repo) => ({
          fullName: repo.fullName,
          private: repo.private,
          ...(typeof repo.canWrite === "boolean" ? { canWrite: repo.canWrite } : {}),
        }))
    : [];

const mergeRepositories = (
  accounts: ReadonlyArray<StoredGitHubAccount>,
): StoredGitHubRepository[] => {
  const merged = new Map<string, StoredGitHubRepository>();
  for (const account of accounts) {
    for (const repo of account.repositories) {
      const key = repo.fullName.toLowerCase();
      const prev = merged.get(key);
      if (!prev || (!prev.canWrite && repo.canWrite)) {
        merged.set(key, repo);
      }
    }
  }
  return [...merged.values()];
};

const normalizeStoredRecord = (raw: Partial<StoredGitHubRecord>): StoredGitHubRecord | null => {
  const accounts: StoredGitHubAccount[] = [];

  if (Array.isArray(raw.accounts)) {
    for (const entry of raw.accounts) {
      if (
        entry != null &&
        typeof entry.token === "string" &&
        entry.token.length > 0 &&
        typeof entry.login === "string" &&
        entry.login.length > 0
      ) {
        const userId = parseValidUserId(entry.userId);
        const normalizedEntry: StoredGitHubAccount = {
          ...(userId !== null ? { userId } : {}),
          token: entry.token,
          ...(typeof entry.refreshToken === "string" ? { refreshToken: entry.refreshToken } : {}),
          ...(typeof entry.expiresAt === "string" ? { expiresAt: entry.expiresAt } : {}),
          ...(typeof entry.refreshTokenExpiresAt === "string"
            ? { refreshTokenExpiresAt: entry.refreshTokenExpiresAt }
            : {}),
          ...(typeof entry.clientId === "string" ? { clientId: entry.clientId } : {}),
          login: entry.login,
          avatarUrl: typeof entry.avatarUrl === "string" ? entry.avatarUrl : null,
          state: entry.state === "expired" ? "expired" : "connected",
          repositories: parseRepos(entry.repositories),
        };
        const existingIndex = accounts.findIndex((existing) =>
          sameAccount(existing, normalizedEntry),
        );
        if (existingIndex >= 0) {
          // Prefer a numeric userId-keyed entry when migrating legacy login-keyed duplicates.
          if (accounts[existingIndex]!.userId == null && normalizedEntry.userId != null) {
            accounts[existingIndex] = normalizedEntry;
          }
          continue;
        }
        accounts.push(normalizedEntry);
      }
    }
  }

  // Backward-compatible upgrade from legacy single-account files.
  if (accounts.length === 0 && typeof raw.token === "string" && typeof raw.login === "string") {
    const userId = parseValidUserId(raw.userId);
    accounts.push({
      ...(userId !== null ? { userId } : {}),
      token: raw.token,
      ...(typeof raw.refreshToken === "string" ? { refreshToken: raw.refreshToken } : {}),
      ...(typeof raw.expiresAt === "string" ? { expiresAt: raw.expiresAt } : {}),
      ...(typeof raw.refreshTokenExpiresAt === "string"
        ? { refreshTokenExpiresAt: raw.refreshTokenExpiresAt }
        : {}),
      ...(typeof raw.clientId === "string" ? { clientId: raw.clientId } : {}),
      login: raw.login,
      avatarUrl: typeof raw.avatarUrl === "string" ? raw.avatarUrl : null,
      state: "connected",
      repositories: parseRepos(raw.repositories),
    });
  }

  if (accounts.length === 0) return null;

  const defaultUserId = parseValidUserId(raw.defaultUserId);
  const defaultAccount =
    (defaultUserId !== null
      ? accounts.find((account) => account.userId === defaultUserId)
      : undefined) ??
    (typeof raw.defaultLogin === "string"
      ? accounts.find((a) => a.login.toLowerCase() === raw.defaultLogin!.toLowerCase())
      : undefined) ??
    accounts[0]!;

  const orderedAccounts = [
    defaultAccount,
    ...accounts.filter((a) => !sameAccount(a, defaultAccount)),
  ].slice(0, OPENBOT_MAX_GITHUB_ACCOUNTS);

  const agentRepos =
    raw.agentRepos && typeof raw.agentRepos === "object" && !Array.isArray(raw.agentRepos)
      ? Object.fromEntries(
          Object.entries(raw.agentRepos)
            .filter(([, repos]) => Array.isArray(repos))
            .map(([agentId, repos]) => [
              agentId,
              repos.filter(
                (item): item is string =>
                  typeof item === "string" && SAFE_REPO_RE.test(item.trim()),
              ),
            ]),
        )
      : undefined;

  return {
    token: defaultAccount.token,
    ...(defaultAccount.refreshToken ? { refreshToken: defaultAccount.refreshToken } : {}),
    ...(defaultAccount.expiresAt ? { expiresAt: defaultAccount.expiresAt } : {}),
    ...(defaultAccount.refreshTokenExpiresAt
      ? { refreshTokenExpiresAt: defaultAccount.refreshTokenExpiresAt }
      : {}),
    ...(defaultAccount.clientId ? { clientId: defaultAccount.clientId } : {}),
    webhookSecret: typeof raw.webhookSecret === "string" ? raw.webhookSecret : null,
    login: defaultAccount.login,
    ...(defaultAccount.userId != null ? { userId: defaultAccount.userId } : {}),
    avatarUrl: defaultAccount.avatarUrl,
    repositories: mergeRepositories(orderedAccounts),
    defaultLogin: defaultAccount.login,
    ...(defaultAccount.userId != null ? { defaultUserId: defaultAccount.userId } : {}),
    accounts: orderedAccounts,
    ...(agentRepos ? { agentRepos } : {}),
  };
};

const extractRepoFromApiPath = (apiPath: string): string | null => {
  const match = /(?:^|\/)repos\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)(?:\/|$|\?)/u.exec(apiPath);
  return match?.[1] ?? null;
};

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const gitConfigCount = (value: string | undefined): number =>
  value && /^\d+$/u.test(value) ? Number(value) : 0;

const gitConfigParameter = (key: string, value: string): string => shellQuote(`${key}=${value}`);

const ownGitConfigParameters = (inherited: string | undefined): string =>
  [
    `m=$(printf '\\047%s\\047' ${GIT_USE_HTTP_PATH_KEY}=true)`,
    `case $GIT_CONFIG_PARAMETERS in (*"$m"*) a=\${GIT_CONFIG_PARAMETERS##*"$m"};; (*) a=;; esac`,
    `a=${shellQuote(inherited ?? "")}$a; GIT_CONFIG_PARAMETERS=\${a# }; export GIT_CONFIG_PARAMETERS`,
  ].join("; ");

class BotTokenRenewError extends Schema.TaggedError<BotTokenRenewError>()("BotTokenRenewError", {
  message: Schema.String,
}) {}

const isGitHubDeviceFlowError = Schema.is(GitHubDeviceFlowError);

const isRefreshRejectedError = (cause: unknown): boolean =>
  (isGitHubDeviceFlowError(cause) && cause.failure === "refresh_rejected") ||
  (cause !== null &&
    typeof cause === "object" &&
    "_tag" in cause &&
    (cause as { _tag?: unknown })._tag === "GitHubDeviceFlowError" &&
    "failure" in cause &&
    (cause as { failure?: unknown }).failure === "refresh_rejected");

const invokeDisconnectListeners = (listeners: ReadonlySet<() => void>): void => {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener errors must never disrupt disconnect cleanup.
    }
  }
};

interface AccountRuntime {
  readonly botTokens: GitHubBotTokens | null;
  refreshing: Deferred.Deferred<StoredGitHubAccount | null> | null;
  renewing: Deferred.Deferred<void> | null;
}

export const makeBotGitHub = Effect.fn("OpenBot.github")(function* (
  stateDir: string,
  changed: () => void,
  httpFetch: typeof fetch = fetch,
  opts?: BotGitHubOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Effect.scope;
  const secrets = yield* ServerSecretStore;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const key = yield* secrets.getOrCreateRandom("openbot-github-key", 32);
  const cipher = routineCipher(key);
  const filePath = path.join(stateDir, "openbot-github.json");
  const cliDir = path.join(stateDir, "openbot-github-cli");
  const lock = Semaphore.makeUnsafe(1);
  const disconnectListeners = new Set<() => void>();
  const accessChangeListeners = new Set<(event: GitHubAccessChangeEvent) => void>();
  const runtimes = new Map<string, AccountRuntime>();

  const env = opts?.env ?? process.env;
  const apiUrl = opts?.apiUrl !== undefined ? opts.apiUrl : env.OPENBOT_API_URL?.trim() || null;
  const nowMs = (): number =>
    opts?.now ? opts.now() : DateTime.toEpochMillis(DateTime.nowUnsafe());
  const registerSecret = (value: string | null | undefined): void => {
    registerGitHubSecretValue(value, opts?.registerSecretValue);
  };
  const refreshIntervalMs = Math.max(
    50,
    Math.trunc(opts?.refreshCheckIntervalMs ?? REFRESH_CHECK_MS),
  );

  let record: StoredGitHubRecord | null = null;
  let lastError: string | null = null;
  let pendingDevice: {
    readonly code: GitHubDeviceCode;
    readonly clientId: string;
    readonly abort: AbortController;
    readonly fiber: Fiber.Fiber<void, never> | null;
  } | null = null;
  let expiredState = false;
  let generation = 0;
  let disposed = false;
  let repositoriesWritten: string | null = null;
  let ownersWritten: string | null = null;

  const accessTokenExpired = (account: StoredGitHubAccount): boolean => {
    const expiresAt = parseExpiresAtMs(account.expiresAt);
    return expiresAt !== null && expiresAt <= nowMs();
  };

  const needsRefresh = (account: StoredGitHubAccount): boolean => {
    const expiresAt = parseExpiresAtMs(account.expiresAt);
    return expiresAt !== null && expiresAt - nowMs() < REFRESH_MARGIN_MS;
  };

  const canRefresh = (account: StoredGitHubAccount): boolean => {
    if (!account.refreshToken) return false;
    const refreshExpiresAt = parseExpiresAtMs(account.refreshTokenExpiresAt);
    return refreshExpiresAt === null || refreshExpiresAt > nowMs();
  };

  const getRuntime = (accountKey: string): AccountRuntime => {
    const existing = runtimes.get(accountKey);
    if (existing) return existing;
    const runtime: AccountRuntime = {
      botTokens: apiUrl
        ? new GitHubBotTokens({
            apiUrl,
            fetch: httpFetch,
            now: nowMs,
            ...(opts?.registerSecretValue ? { registerSecretValue: opts.registerSecretValue } : {}),
          })
        : null,
      refreshing: null,
      renewing: null,
    };
    runtimes.set(accountKey, runtime);
    return runtime;
  };

  const writeOwnerOnlyAtomically = Effect.fn("OpenBot.githubWriteOwnerOnly")(function* (
    targetPath: string,
    contents: string,
  ) {
    yield* writeFileStringAtomically({ filePath: targetPath, contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    // Enforce 0o600 even when overwriting a pre-existing file that had broader permissions.
    yield* fs.chmod(targetPath, 0o600).pipe(Effect.ignore);
  });

  if (yield* fs.exists(filePath)) {
    const info = yield* fs.stat(filePath).pipe(Effect.orElseSucceed(() => null));
    if (info && Number(info.size) > MAX_GITHUB_ENVELOPE_BYTES) {
      lastError = "The saved GitHub connection file exceeds the 256 KB size limit.";
    } else {
      const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
      if (raw && Buffer.byteLength(raw, "utf8") > MAX_GITHUB_ENVELOPE_BYTES) {
        lastError = "The saved GitHub connection file exceeds the 256 KB size limit.";
      } else if (raw) {
        record = yield* Effect.try({
          try: () => {
            const envelope = parseJsonUnknown(raw) as { version?: number; record?: string };
            if (envelope.version !== 1 || typeof envelope.record !== "string") return null;
            const plain = cipher.decrypt(Buffer.from(envelope.record, "base64"));
            const parsed = parseJsonUnknown(plain) as Partial<StoredGitHubRecord>;
            return normalizeStoredRecord(parsed);
          },
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
      }
    }
  }

  // Register loaded secrets and mark expired non-refreshable tokens on startup.
  if (record?.accounts) {
    registerSecret(record.webhookSecret);
    let mutatedOnLoad = false;
    const checkedAccounts = record.accounts.map((account) => {
      registerSecret(account.token);
      registerSecret(account.refreshToken);
      if (account.state !== "expired" && !canRefresh(account) && accessTokenExpired(account)) {
        mutatedOnLoad = true;
        return { ...account, state: "expired" as const };
      }
      return account;
    });
    if (mutatedOnLoad) {
      record = normalizeStoredRecord({ ...record, accounts: checkedAccounts });
    }
  }

  const storedAccounts = (): ReadonlyArray<StoredGitHubAccount> => record?.accounts ?? [];

  const connectedAccounts = (): ReadonlyArray<StoredGitHubAccount> =>
    storedAccounts().filter((account) => account.state === "connected");

  const defaultAccount = (): StoredGitHubAccount | null => {
    const connected = connectedAccounts();
    if (connected.length === 0) return null;
    if (record?.defaultUserId != null) {
      const byId = connected.find((a) => a.userId === record!.defaultUserId);
      if (byId) return byId;
    }
    if (record?.defaultLogin) {
      const found = connected.find(
        (a) => a.login.toLowerCase() === record!.defaultLogin!.toLowerCase(),
      );
      if (found) return found;
    }
    return connected[0] ?? null;
  };

  const botTokenForRepo = (repoFullName: string): string | null => {
    const [owner = "", name = ""] = repoFullName.trim().split("/");
    if (!owner || !name) return null;
    for (const account of connectedAccounts()) {
      const token = runtimes.get(accountKeyOf(account))?.botTokens?.forRepository(owner, name);
      if (token) return token;
    }
    return null;
  };

  const accountForRepo = (
    repoFullName?: string | null,
    login?: string | null,
  ): StoredGitHubAccount | null => {
    const accounts = connectedAccounts();
    if (accounts.length === 0) return null;
    if (login) {
      const byLogin = accounts.find((a) => a.login.toLowerCase() === login.toLowerCase());
      if (byLogin) return byLogin;
    }
    if (repoFullName) {
      const needle = repoFullName.trim().toLowerCase();
      const [owner = "", name = ""] = needle.split("/");
      if (owner && name) {
        const byBot = accounts.find((a) =>
          Boolean(runtimes.get(accountKeyOf(a))?.botTokens?.forRepository(owner, name)),
        );
        if (byBot) return byBot;
      }
      const exactWrite = accounts.find((a) =>
        a.repositories.some((r) => r.fullName.toLowerCase() === needle && r.canWrite),
      );
      if (exactWrite) return exactWrite;
      const exact = accounts.find((a) =>
        a.repositories.some((r) => r.fullName.toLowerCase() === needle),
      );
      if (exact) return exact;
      if (owner) {
        const byOwner = accounts.find((a) => a.login.toLowerCase() === owner);
        if (byOwner) return byOwner;
        const byBotOwner = accounts.find((a) =>
          Boolean(runtimes.get(accountKeyOf(a))?.botTokens?.reachesOwner(owner)),
        );
        if (byBotOwner) return byBotOwner;
      }
    }
    return defaultAccount();
  };

  const repositoryToken = (owner: string, name: string): string | null => {
    const fullName = `${owner}/${name}`;
    const bot = botTokenForRepo(fullName);
    if (bot) return bot;
    const account = accountForRepo(fullName);
    const primary = defaultAccount();
    if (!account || (primary && sameAccount(account, primary))) return null;
    return accessTokenExpired(account) ? null : account.token;
  };

  const writeRoutingFiles = Effect.fn("OpenBot.githubWriteRoutingFiles")(function* (
    connected: ReadonlyArray<StoredGitHubAccount>,
  ) {
    const repositories = new Map<string, string>();
    const owners = new Map<string, string>();
    for (const account of connected) {
      owners.set(account.login.toLowerCase(), account.token);
    }
    for (const account of connected) {
      const botTokens = runtimes.get(accountKeyOf(account))?.botTokens;
      if (botTokens) {
        for (const [repository, token] of botTokens.entries()) {
          if (!repositories.has(repository)) repositories.set(repository, token);
        }
        for (const owner of botTokens.owners()) {
          if (!owners.has(owner)) owners.set(owner, account.token);
        }
      }
    }
    // Also route non-primary connected accounts' repositories to their owning account token.
    const primary = defaultAccount();
    for (const account of connected) {
      if (primary && sameAccount(account, primary)) continue;
      for (const repo of account.repositories) {
        const repoKey = repo.fullName.toLowerCase();
        if (!repositories.has(repoKey)) {
          repositories.set(repoKey, account.token);
        }
      }
    }
    const repositoriesContent = [...repositories]
      .map(([repository, token]) => `${repository}\t${token}\n`)
      .join("");
    if (repositoriesContent !== repositoriesWritten) {
      yield* writeOwnerOnlyAtomically(path.join(cliDir, "repositories"), repositoriesContent).pipe(
        Effect.ignore,
      );
      repositoriesWritten = repositoriesContent;
    }
    const ownersContent = [...owners].map(([owner, token]) => `${owner}\t${token}\n`).join("");
    if (ownersContent !== ownersWritten) {
      yield* writeOwnerOnlyAtomically(path.join(cliDir, "owners"), ownersContent).pipe(
        Effect.ignore,
      );
      ownersWritten = ownersContent;
    }
  });

  const syncCliCredentials = Effect.fn("OpenBot.githubSyncCliCredentials")(function* (
    next: StoredGitHubRecord | null,
  ) {
    const connected = (next?.accounts ?? []).filter((account) => account.state === "connected");
    const primary =
      (next?.defaultUserId != null
        ? connected.find((a) => a.userId === next.defaultUserId)
        : undefined) ??
      (next?.defaultLogin
        ? connected.find((a) => a.login.toLowerCase() === next.defaultLogin!.toLowerCase())
        : undefined) ??
      connected[0] ??
      null;
    if (!primary || connected.length === 0) {
      repositoriesWritten = null;
      ownersWritten = null;
      yield* fs.remove(cliDir, { recursive: true, force: true }).pipe(Effect.ignore);
      return;
    }
    const ghDir = path.join(cliDir, "gh");
    yield* fs.makeDirectory(ghDir, { recursive: true }).pipe(Effect.ignore);
    yield* fs.chmod(cliDir, 0o700).pipe(Effect.ignore);
    yield* fs.chmod(ghDir, 0o700).pipe(Effect.ignore);
    const hostsYaml = [
      "github.com:",
      "    users:",
      ...connected.flatMap((account) => [
        `        ${account.login}:`,
        `            oauth_token: ${account.token}`,
      ]),
      "    git_protocol: https",
      `    oauth_token: ${primary.token}`,
      `    user: ${primary.login}`,
      "",
    ].join("\n");
    const configPath = path.join(ghDir, "config.yml");
    if (!(yield* fs.exists(configPath))) {
      yield* writeOwnerOnlyAtomically(configPath, 'version: "1"\n').pipe(Effect.ignore);
    }
    yield* writeOwnerOnlyAtomically(path.join(ghDir, "hosts.yml"), hostsYaml).pipe(Effect.ignore);
    yield* writeOwnerOnlyAtomically(path.join(cliDir, "token"), primary.token).pipe(Effect.ignore);
    yield* writeRoutingFiles(connected);
  });

  const persist = Effect.fn("OpenBot.githubPersist")(function* (next: StoredGitHubRecord | null) {
    if (next === null) {
      if (yield* fs.exists(filePath)) {
        yield* fs.remove(filePath).pipe(Effect.ignore);
      }
      record = null;
      yield* syncCliCredentials(null);
      return;
    }
    const normalized = normalizeStoredRecord(next);
    if (!normalized) {
      if (yield* fs.exists(filePath)) {
        yield* fs.remove(filePath).pipe(Effect.ignore);
      }
      record = null;
      yield* syncCliCredentials(null);
      return;
    }
    const encrypted = cipher.encrypt(encodeJsonUnknown(normalized)).toString("base64");
    yield* writeOwnerOnlyAtomically(filePath, encodeJsonUnknown({ version: 1, record: encrypted }));
    record = normalized;
    yield* syncCliCredentials(normalized);
  });

  if (record) {
    yield* syncCliCredentials(record);
  }

  const fetchAccount = Effect.fn("OpenBot.githubFetchAccount")(function* (token: string) {
    const userResponse = yield* Effect.tryPromise({
      try: () => httpFetch("https://api.github.com/user", { headers: githubHeaders(token) }),
      catch: () => refused("Could not reach GitHub API."),
    });
    if (!userResponse.ok) {
      return yield* refused(`GitHub rejected the token (HTTP ${userResponse.status}).`);
    }
    const user = (yield* Effect.tryPromise({
      try: () => userResponse.json(),
      catch: () => refused("Invalid response from GitHub API."),
    })) as { id?: unknown; login?: unknown; avatar_url?: unknown };
    if (typeof user.login !== "string" || user.login.length === 0) {
      return yield* refused("GitHub did not return an account login.");
    }
    const userId = parseValidUserId(user.id);
    const repositories: StoredGitHubRepository[] = [];
    const seenRepos = new Set<string>();
    for (let page = 1; page <= MAX_REPO_PAGES; page += 1) {
      const reposResponse = yield* Effect.tryPromise({
        try: () =>
          httpFetch(`https://api.github.com/user/repos?per_page=100&sort=updated&page=${page}`, {
            headers: githubHeaders(token),
          }),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (!reposResponse?.ok) break;
      const parsed = (yield* Effect.tryPromise({
        try: () => reposResponse.json(),
        catch: () => [],
      }).pipe(Effect.orElseSucceed(() => []))) as Array<{
        full_name?: unknown;
        private?: unknown;
        permissions?: {
          push?: unknown;
          admin?: unknown;
          maintain?: unknown;
        };
      }>;
      if (!Array.isArray(parsed) || parsed.length === 0) break;
      for (const item of parsed) {
        if (typeof item.full_name !== "string") continue;
        const repoKey = item.full_name.toLowerCase();
        if (seenRepos.has(repoKey)) continue;
        seenRepos.add(repoKey);
        repositories.push({
          fullName: item.full_name,
          private: item.private === true,
          canWrite: Boolean(
            item.permissions?.push === true ||
            item.permissions?.admin === true ||
            item.permissions?.maintain === true,
          ),
        });
      }
      if (parsed.length < 100) break;
    }
    return {
      userId,
      login: user.login,
      avatarUrl: typeof user.avatar_url === "string" ? user.avatar_url : null,
      repositories,
    };
  });

  const findAccountByKey = (accountKey: string): StoredGitHubAccount | null =>
    storedAccounts().find((account) => accountKeyOf(account) === accountKey) ?? null;

  const expireAccountLocked = Effect.fn("OpenBot.githubExpireAccountLocked")(function* (
    accountKey: string,
    opts?: { readonly clearRefreshToken?: boolean },
  ) {
    if (!record) return;
    const currentAccounts = storedAccounts();
    const target = currentAccounts.find((a) => accountKeyOf(a) === accountKey);
    if (!target) return;
    const now = nowMs();
    const existingExp = parseExpiresAtMs(target.expiresAt);
    const updated = currentAccounts.map((a): StoredGitHubAccount => {
      if (accountKeyOf(a) !== accountKey) return a;
      if (opts?.clearRefreshToken) {
        return {
          ...a,
          expiresAt: formatEpochIso(Math.min(existingExp ?? now, now)),
          refreshToken: null,
          refreshTokenExpiresAt: null,
          state: "expired",
        };
      }
      return { ...a, state: "expired" };
    });
    runtimes.get(accountKey)?.botTokens?.clear();
    if (updated.every((a) => a.state === "expired")) {
      lastError = "GitHub authorization expired. Reconnect GitHub to continue.";
    }
    yield* persist({ ...record, accounts: updated }).pipe(Effect.ignore);
    invokeListeners(accessChangeListeners, {
      kind: "accountExpired",
      login: target.login,
      accountKey,
    });
    changed();
  });

  const runAccountRefresh = Effect.fn("OpenBot.githubRunAccountRefresh")(function* (
    accountKey: string,
  ): Effect.fn.Return<StoredGitHubAccount | null> {
    const startGeneration = generation;
    const current = findAccountByKey(accountKey);
    if (!current || current.state === "expired" || disposed) return null;

    const isStillCurrent = (): boolean => {
      if (disposed || generation !== startGeneration) return false;
      const latest = findAccountByKey(accountKey);
      return (
        latest !== null &&
        latest.token === current.token &&
        latest.refreshToken === current.refreshToken
      );
    };

    if (!current.refreshToken || !canRefresh(current)) {
      yield* lock.withPermit(
        Effect.gen(function* () {
          if (isStillCurrent()) {
            yield* expireAccountLocked(accountKey);
          }
        }),
      );
      return null;
    }

    const clientId = current.clientId ?? resolveGitHubDeviceClientId(undefined, env);
    if (!clientId) return current;

    const refreshed = yield* refreshGitHubToken({
      clientId,
      refreshToken: current.refreshToken,
      fetch: httpFetch,
      now: nowMs,
    }).pipe(Effect.result);

    if (Result.isFailure(refreshed)) {
      if (isRefreshRejectedError(refreshed.failure.cause)) {
        yield* lock.withPermit(
          Effect.gen(function* () {
            if (isStillCurrent()) {
              yield* expireAccountLocked(accountKey, { clearRefreshToken: true });
            }
          }),
        );
        return null;
      }
      // Transient/network error: keep account connected so the next 60s tick retries.
      return findAccountByKey(accountKey);
    }

    const tokens = refreshed.success;
    registerSecret(tokens.accessToken);
    registerSecret(tokens.refreshToken);

    const committed = yield* lock.withPermit(
      Effect.gen(function* () {
        if (!isStillCurrent() || !record) return null;
        const nextAccount: StoredGitHubAccount = {
          ...current,
          token: tokens.accessToken,
          expiresAt: formatEpochIso(tokens.accessTokenExpiresAt) ?? current.expiresAt,
          refreshToken: tokens.refreshToken ?? current.refreshToken,
          refreshTokenExpiresAt: tokens.refreshToken
            ? formatEpochIso(tokens.refreshTokenExpiresAt)
            : current.refreshTokenExpiresAt,
          state: "connected",
        };
        const updatedAccounts = storedAccounts().map((a) =>
          accountKeyOf(a) === accountKey ? nextAccount : a,
        );
        yield* persist({ ...record, accounts: updatedAccounts }).pipe(Effect.ignore);
        return nextAccount;
      }),
    );

    return committed;
  });

  const refreshAccountDeduplicated = Effect.fn("OpenBot.githubRefreshAccount")(function* (
    accountKey: string,
  ): Effect.fn.Return<StoredGitHubAccount | null> {
    const runtime = getRuntime(accountKey);
    if (runtime.refreshing) {
      return yield* Deferred.await(runtime.refreshing);
    }
    const prevToken = findAccountByKey(accountKey)?.token ?? null;
    const done = Deferred.makeUnsafe<StoredGitHubAccount | null>();
    runtime.refreshing = done;
    const result = yield* runAccountRefresh(accountKey).pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          if (runtime.refreshing === done) runtime.refreshing = null;
          yield* Deferred.done(done, exit);
        }),
      ),
    );
    if (result && result.token !== prevToken) {
      invokeListeners(accessChangeListeners, {
        kind: "tokenChanged",
        login: result.login,
        accountKey,
      });
    }
    return result;
  });

  const ensureFreshAccount = Effect.fn("OpenBot.githubEnsureFreshAccount")(function* (
    account: StoredGitHubAccount | null,
  ): Effect.fn.Return<StoredGitHubAccount | null> {
    if (!account || account.state === "expired") return null;
    if (!needsRefresh(account)) return account;
    const accountKey = accountKeyOf(account);
    const refreshed =
      (yield* refreshAccountDeduplicated(accountKey)) ?? findAccountByKey(accountKey);
    if (!refreshed || refreshed.state === "expired" || accessTokenExpired(refreshed)) {
      return null;
    }
    return refreshed;
  });

  const refusedToken = Effect.fn("OpenBot.githubRefusedToken")(function* (token: string) {
    if (disposed) return;
    const match = connectedAccounts().find((account) => account.token === token);
    if (!match) return;
    yield* Effect.forkIn(
      refreshAccountDeduplicated(accountKeyOf(match)).pipe(Effect.asVoid, Effect.ignore),
      scope,
    );
  });

  const renewBotTokensForAccount = Effect.fn("OpenBot.githubRenewBotTokensForAccount")(function* (
    accountKey: string,
  ) {
    const runtime = getRuntime(accountKey);
    if (!runtime.botTokens) return;
    if (runtime.renewing) {
      return yield* Deferred.await(runtime.renewing);
    }
    const done = Deferred.makeUnsafe<void>();
    runtime.renewing = done;
    return yield* Effect.gen(function* () {
      const startGeneration = generation;
      const account = yield* ensureFreshAccount(findAccountByKey(accountKey));
      if (!account || !runtime.botTokens) return;
      const wasRefused = yield* runtime.botTokens.renew(account.token);
      if (wasRefused) {
        yield* refusedToken(account.token);
      }
      const updated = yield* lock.withPermit(
        Effect.gen(function* () {
          if (disposed || generation !== startGeneration || runtimes.get(accountKey) !== runtime) {
            return false;
          }
          const latest = findAccountByKey(accountKey);
          if (!latest || latest.state === "expired") return false;
          yield* writeRoutingFiles(connectedAccounts());
          return true;
        }),
      );
      if (updated) {
        invokeListeners(accessChangeListeners, { kind: "botTokensChanged" });
      }
    }).pipe(
      Effect.onExit((exit) => Deferred.done(done, exit)),
      Effect.ensuring(
        Effect.sync(() => {
          if (runtime.renewing === done) runtime.renewing = null;
        }),
      ),
    );
  });

  const renewDueBotTokens = Effect.fn("OpenBot.githubRenewDueBotTokens")(function* () {
    if (!apiUrl || disposed) return;
    yield* Effect.forEach(
      connectedAccounts().filter((account) => getRuntime(accountKeyOf(account)).botTokens?.due()),
      (account) => renewBotTokensForAccount(accountKeyOf(account)).pipe(Effect.ignore),
      { concurrency: "unbounded", discard: true },
    );
  });

  const checkRefresh = Effect.fn("OpenBot.githubCheckRefresh")(function* () {
    if (disposed) return;
    for (const account of connectedAccounts()) {
      const accountKey = accountKeyOf(account);
      if (needsRefresh(account)) {
        yield* Effect.forkIn(
          refreshAccountDeduplicated(accountKey).pipe(Effect.asVoid, Effect.ignore),
          scope,
        );
      }
      if (apiUrl && getRuntime(accountKey).botTokens?.due()) {
        yield* Effect.forkIn(
          renewBotTokensForAccount(accountKey).pipe(Effect.asVoid, Effect.ignore),
          scope,
        );
      }
    }
  });

  // Periodic 60s background refresh + bot token renewal loop, cancelled automatically with scope.
  yield* Effect.forkIn(
    Effect.forever(
      Effect.sleep(Duration.millis(refreshIntervalMs)).pipe(
        Effect.andThen(checkRefresh().pipe(Effect.ignore)),
      ),
    ),
    scope,
  );

  // Trigger an initial proactive refresh check on startup if loaded tokens need renewal.
  if (connectedAccounts().some((account) => needsRefresh(account))) {
    yield* checkRefresh();
  }

  const pages = (): { readonly installUrl: string | null; readonly revokeUrl: string | null } => {
    const app = resolveGitHubAppConfig(env);
    if (!app) return { installUrl: null, revokeUrl: null };
    return {
      installUrl: `https://github.com/apps/${app.slug}/installations/new`,
      revokeUrl: `https://github.com/settings/connections/applications/${encodeURIComponent(app.clientId)}`,
    };
  };

  const snapshot = (): BotGitHubSnapshot => {
    const app = resolveGitHubAppConfig(env);
    const urls = pages();
    const accounts = storedAccounts();
    const connected = connectedAccounts();
    const primary = defaultAccount() ?? accounts[0] ?? null;
    const publicAccounts: OpenBotGitHubAccount[] = accounts.map((account) => ({
      login: account.login,
      avatarUrl: account.avatarUrl,
      state: account.state,
      isDefault: primary !== null && sameAccount(account, primary),
      repositories: account.repositories.map((repo) => ({
        fullName: repo.fullName,
        private: repo.private,
      })),
    }));
    const anyConnected = connected.length > 0;
    const state = pendingDevice
      ? "pending"
      : anyConnected
        ? "connected"
        : accounts.length > 0 || expiredState
          ? "expired"
          : "disconnected";

    return {
      available: app !== null,
      installUrl: urls.installUrl,
      revokeUrl: urls.revokeUrl,
      connected: anyConnected,
      state,
      login: primary?.login ?? null,
      avatarUrl: primary?.avatarUrl ?? null,
      defaultLogin: primary?.login ?? null,
      accounts: publicAccounts,
      ...(pendingDevice
        ? {
            userCode: pendingDevice.code.userCode,
            verificationUri: pendingDevice.code.verificationUri,
          }
        : { userCode: null, verificationUri: null }),
      webhookSecretSet: Boolean(record?.webhookSecret),
      webhookPath: OPENBOT_GITHUB_WEBHOOK_PATH,
      repositories: mergeRepositories(connected).map((repo) => ({
        fullName: repo.fullName,
        private: repo.private,
      })),
      ...(record?.agentRepos
        ? {
            botRepos: Object.fromEntries(
              Object.entries(record.agentRepos).map(([agentId, repos]) => [agentId, [...repos]]),
            ),
          }
        : {}),
      error: lastError,
    };
  };

  const catalog = () =>
    Effect.sync(() => {
      const primary = defaultAccount();
      const connected = connectedAccounts();
      return {
        connected: primary !== null,
        login: primary?.login ?? null,
        repositories: mergeRepositories(connected).map((repo) => ({
          fullName: repo.fullName,
          private: repo.private,
          canWrite: repo.canWrite === true || botTokenForRepo(repo.fullName) !== null,
          events: [...OPENBOT_GITHUB_TRIGGER_EVENTS],
        })),
      };
    });

  const restRequest = Effect.fn("OpenBot.githubRestRequest")(function* (input: {
    readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    readonly apiPath: string;
    readonly body?: unknown;
    readonly login?: string | undefined;
    readonly repo?: string | undefined;
  }) {
    const inferredRepo = input.repo ?? extractRepoFromApiPath(input.apiPath);
    const candidate = accountForRepo(inferredRepo, input.login);
    const account = yield* ensureFreshAccount(candidate);
    if (!account) return yield* refused("GitHub is not connected.");
    const url = resolveGitHubApiUrl(input.apiPath);
    if (!url) {
      return yield* refused("GitHub API path must target https://api.github.com.");
    }
    const headers: Record<string, string> = {
      ...githubHeaders(account.token),
      ...(input.body !== undefined ? { "Content-Type": "application/json" } : {}),
    };
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(url, {
          method: input.method,
          headers,
          redirect: "error",
          ...(input.body !== undefined ? { body: encodeJsonUnknown(input.body) } : {}),
        }),
      catch: () => refused("Could not reach GitHub API."),
    });
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => refused("Could not read response from GitHub API."),
    });
    if (response.status === 401) {
      yield* refusedToken(account.token);
    }
    if (!response.ok) {
      return yield* refused(
        `GitHub API request failed (HTTP ${response.status}): ${redactGitHubSecrets(text.slice(0, 300))}`,
      );
    }
    if (!text.trim()) return null;
    return yield* Effect.try({
      try: () => parseJsonUnknown(text),
      catch: () => refused("Invalid JSON response from GitHub API."),
    }).pipe(Effect.orElseSucceed(() => text));
  });

  const canRead = Effect.fn("OpenBot.githubCanRead")(function* (
    owner: string,
    name: string,
    signal?: AbortSignal,
  ): Effect.fn.Return<boolean | null> {
    const account = yield* ensureFreshAccount(accountForRepo(`${owner}/${name}`));
    if (!account) return null;
    return yield* Effect.tryPromise({
      try: async () => {
        const timeout = AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS);
        const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const response = await httpFetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
          {
            headers: githubHeaders(account.token),
            signal: combined,
          },
        );
        await response.body?.cancel().catch(() => {});
        if (response.status === 404) return false;
        return response.ok ? true : null;
      },
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
  });

  const downloadMirrorAttachment = (url: string, maxBytes: number): Promise<Uint8Array | null> =>
    (async () => {
      try {
        let current = url;
        for (let redirects = 0; ; redirects += 1) {
          const parsed = URL.parse(current);
          if (!parsed || parsed.protocol !== "https:") return null;
          if (!SAFE_MIRROR_HOSTS.has(parsed.hostname.toLowerCase())) return null;
          const res = await httpFetch(parsed.href, { redirect: "manual" });
          if (res.status >= 300 && res.status < 400) {
            await res.body?.cancel().catch(() => {});
            const location = res.headers.get("location");
            if (!location || redirects >= ATTACHMENT_REDIRECT_LIMIT) return null;
            const next = URL.parse(location, parsed.href);
            if (!next) return null;
            current = next.href;
            continue;
          }
          if (!res.ok) return null;
          return await readResponseBytesCapped(res, maxBytes);
        }
      } catch {
        return null;
      }
    })();

  const repositoryTokens = Effect.fn("OpenBot.githubRepositoryTokens")(function* (
    fullName: string,
  ): Effect.fn.Return<{ readonly user: string; readonly bot: string | null } | null> {
    yield* renewDueBotTokens();
    const account = yield* ensureFreshAccount(accountForRepo(fullName));
    if (!account) return null;
    const [owner = "", name = ""] = fullName.trim().split("/");
    const bot =
      owner && name
        ? (runtimes.get(accountKeyOf(account))?.botTokens?.forRepository(owner, name) ??
          botTokenForRepo(fullName))
        : null;
    return { user: account.token, bot };
  });

  const workflowApi: WorkflowGitHubApi = createGitHubRest({
    fetch: httpFetch,
    tokens: (repository) =>
      repositoryTokens(repository).pipe(
        Effect.map((found) => (found ? { user: found.user, bot: found.bot ?? found.user } : null)),
      ),
    download: (url, maxBytes) =>
      Effect.promise(
        async () => (await downloadMirrorAttachment(url, maxBytes)) ?? new Uint8Array(),
      ),
  });

  const repositoryOptions = Effect.fn("OpenBot.githubRepositoryOptions")(function* (
    rawRepo: string,
  ): Effect.fn.Return<GitHubRepositoryOptions, OpenBotChannelError> {
    const repo = rawRepo.trim();
    if (!SAFE_REPO_RE.test(repo)) {
      return yield* refused("Invalid GitHub repository name.");
    }
    const result = yield* workflowApi
      .options(repo)
      .pipe(Effect.mapError((failure) => refused(redactGitHubSecrets(failure.message))));
    return {
      labels: result.labels.map((label) => ({ name: label.name, color: label.color })),
      people: [...result.people],
    };
  });

  const options = Effect.fn("OpenBot.githubOptions")(function* (rawRepo: string) {
    const repo = rawRepo.trim();
    if (!SAFE_REPO_RE.test(repo)) {
      return {
        labels: [] as string[],
        labelDetails: [] as GitHubRepositoryLabelOption[],
        assignees: [] as string[],
      };
    }
    const result = yield* repositoryOptions(repo).pipe(Effect.result);
    if (Result.isFailure(result)) {
      return {
        labels: [] as string[],
        labelDetails: [] as GitHubRepositoryLabelOption[],
        assignees: [] as string[],
        error: result.failure.message,
      };
    }
    return {
      labels: result.success.labels.map((label) => label.name),
      labelDetails: [...result.success.labels],
      assignees: [...result.success.people],
    };
  });

  const upsertAccount = Effect.fn("OpenBot.githubUpsertAccount")(function* (
    nextAccount: StoredGitHubAccount,
    opts?: {
      readonly webhookSecret?: string | null | undefined;
      readonly makeDefault?: boolean | undefined;
    },
  ) {
    registerSecret(nextAccount.token);
    registerSecret(nextAccount.refreshToken);
    if (opts?.webhookSecret) registerSecret(opts.webhookSecret);

    const existing = storedAccounts();
    const index = existing.findIndex((a) => sameAccount(a, nextAccount));
    if (index < 0 && existing.length >= OPENBOT_MAX_GITHUB_ACCOUNTS) {
      return yield* refused(
        `You can connect at most ${OPENBOT_MAX_GITHUB_ACCOUNTS} GitHub accounts.`,
      );
    }
    const prevAccount = index >= 0 ? existing[index]! : null;
    const prevKey = prevAccount ? accountKeyOf(prevAccount) : null;
    const nextKey = accountKeyOf(nextAccount);
    if (prevKey && prevKey !== nextKey) {
      runtimes.get(prevKey)?.botTokens?.clear();
      runtimes.delete(prevKey);
    }
    const updatedAccounts =
      index >= 0
        ? existing.map((a, i) => (i === index ? nextAccount : a))
        : [...existing, nextAccount];
    const wasDefault =
      prevAccount !== null &&
      ((record?.defaultUserId != null && prevAccount.userId === record.defaultUserId) ||
        (record?.defaultLogin != null &&
          prevAccount.login.toLowerCase() === record.defaultLogin.toLowerCase()));
    const setAsDefault = Boolean(opts?.makeDefault) || !record?.defaultLogin || wasDefault;
    const defaultLogin = setAsDefault
      ? nextAccount.login
      : (record?.defaultLogin ?? nextAccount.login);
    const defaultUserId = setAsDefault
      ? (nextAccount.userId ?? null)
      : (record?.defaultUserId ?? null);
    const webhookSecret =
      opts?.webhookSecret !== undefined ? opts.webhookSecret : (record?.webhookSecret ?? null);
    yield* persist({
      token: nextAccount.token,
      ...(nextAccount.refreshToken ? { refreshToken: nextAccount.refreshToken } : {}),
      ...(nextAccount.expiresAt ? { expiresAt: nextAccount.expiresAt } : {}),
      ...(nextAccount.refreshTokenExpiresAt
        ? { refreshTokenExpiresAt: nextAccount.refreshTokenExpiresAt }
        : {}),
      ...(nextAccount.clientId ? { clientId: nextAccount.clientId } : {}),
      login: nextAccount.login,
      ...(nextAccount.userId != null ? { userId: nextAccount.userId } : {}),
      avatarUrl: nextAccount.avatarUrl,
      repositories: mergeRepositories(updatedAccounts),
      webhookSecret,
      defaultLogin,
      ...(defaultUserId != null ? { defaultUserId } : {}),
      accounts: updatedAccounts,
      ...(record?.agentRepos ? { agentRepos: record.agentRepos } : {}),
    }).pipe(Effect.mapError(() => refused("Could not save GitHub connection.")));
    if (prevAccount && prevAccount.token !== nextAccount.token) {
      invokeListeners(accessChangeListeners, {
        kind: "tokenChanged",
        login: nextAccount.login,
        accountKey: nextKey,
      });
    }
  });

  const cancelPendingDeviceFlow = Effect.fn("OpenBot.githubCancelDeviceFlow")(function* () {
    const active = pendingDevice;
    pendingDevice = null;
    if (active) {
      active.abort.abort();
      if (active.fiber) {
        yield* Fiber.interrupt(active.fiber).pipe(Effect.ignore);
      }
    }
  });

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      disposed = true;
      generation += 1;
      for (const runtime of runtimes.values()) {
        runtime.botTokens?.clear();
      }
      runtimes.clear();
      yield* cancelPendingDeviceFlow().pipe(Effect.ignore);
    }),
  );

  const action = Effect.fn("OpenBot.githubAction")(function* (
    input: OpenBotGitHubAction,
  ): Effect.fn.Return<BotGitHubSnapshot, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "connect":
          case "addAccount": {
            yield* cancelPendingDeviceFlow();
            const token = input.token.trim();
            if (!token) return yield* refused("GitHub token is required.");
            registerSecret(token);
            const account = yield* fetchAccount(token).pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  lastError = redactGitHubSecrets(error.message);
                  changed();
                }),
              ),
            );
            lastError = null;
            expiredState = false;
            const webhookSecret =
              input.webhookSecret !== undefined ? input.webhookSecret.trim() || null : undefined;
            const makeDefault =
              input.makeDefault !== undefined
                ? input.makeDefault
                : input._tag === "connect" || storedAccounts().length === 0;
            yield* upsertAccount(
              {
                ...(account.userId !== null ? { userId: account.userId } : {}),
                token,
                login: account.login,
                avatarUrl: account.avatarUrl,
                state: "connected",
                repositories: account.repositories,
              },
              { webhookSecret, makeDefault },
            );
            if (apiUrl) {
              const accountKey = accountKeyOf({ userId: account.userId, login: account.login });
              yield* Effect.forkIn(renewBotTokensForAccount(accountKey).pipe(Effect.ignore), scope);
            }
            changed();
            return snapshot();
          }
          case "setDefaultAccount": {
            if (!record) return yield* refused("Connect GitHub first.");
            const found = storedAccounts().find(
              (a) => a.login.toLowerCase() === input.login.trim().toLowerCase(),
            );
            if (!found) return yield* notFound(`GitHub account "${input.login}" is not connected.`);
            yield* persist({
              ...record,
              defaultLogin: found.login,
              defaultUserId: found.userId ?? null,
            }).pipe(Effect.mapError(() => refused("Could not update default GitHub account.")));
            changed();
            return snapshot();
          }
          case "removeAccount": {
            if (!record) return snapshot();
            const target = input.login.trim().toLowerCase();
            const removed = storedAccounts().find((a) => a.login.toLowerCase() === target);
            if (!removed) {
              return yield* notFound(`GitHub account "${input.login}" is not connected.`);
            }
            const removedKey = accountKeyOf(removed);
            runtimes.get(removedKey)?.botTokens?.clear();
            runtimes.delete(removedKey);
            const remaining = storedAccounts().filter((a) => !sameAccount(a, removed));
            if (remaining.length === 0) {
              generation += 1;
              yield* cancelPendingDeviceFlow();
              lastError = null;
              expiredState = false;
              yield* persist(null).pipe(Effect.ignore);
              invokeListeners(accessChangeListeners, { kind: "disconnected" });
              invokeDisconnectListeners(disconnectListeners);
              changed();
              return snapshot();
            }
            const nextDefault =
              record.defaultLogin?.toLowerCase() === target ? remaining[0]! : null;
            yield* persist({
              ...record,
              ...(nextDefault
                ? {
                    defaultLogin: nextDefault.login,
                    defaultUserId: nextDefault.userId ?? null,
                  }
                : {}),
              accounts: remaining,
            }).pipe(Effect.mapError(() => refused("Could not remove GitHub account.")));
            invokeListeners(accessChangeListeners, {
              kind: "accountRemoved",
              login: removed.login,
              accountKey: removedKey,
            });
            changed();
            return snapshot();
          }
          case "startDeviceFlow": {
            yield* cancelPendingDeviceFlow();
            const clientId = resolveGitHubDeviceClientId(input.clientId, env);
            if (!clientId) {
              return yield* refused("Invalid GitHub OAuth client ID.");
            }
            const abort = makeDeviceFlowController();
            const code = yield* requestGitHubDeviceCode({
              clientId,
              fetch: httpFetch,
              now: nowMs,
              signal: abort.signal,
            }).pipe(
              Effect.mapError((error) => {
                const msg = redactGitHubSecrets(error.message || "Could not start GitHub sign-in.");
                lastError = msg;
                changed();
                return refused(msg);
              }),
            );
            lastError = null;
            expiredState = false;
            const pollFiber = yield* Effect.forkIn(
              Effect.gen(function* () {
                const tokenSet = yield* pollGitHubDeviceToken({
                  clientId,
                  device: code,
                  fetch: httpFetch,
                  now: nowMs,
                  signal: abort.signal,
                });
                registerSecret(tokenSet.accessToken);
                registerSecret(tokenSet.refreshToken);
                const account = yield* fetchAccount(tokenSet.accessToken);
                const committedKey = yield* lock.withPermit(
                  Effect.gen(function* () {
                    // Guard against cancelled or superseded device flows completing late.
                    if (pendingDevice?.abort !== abort || abort.signal.aborted || disposed) {
                      return null;
                    }
                    const nextAccount: StoredGitHubAccount = {
                      ...(account.userId !== null ? { userId: account.userId } : {}),
                      token: tokenSet.accessToken,
                      refreshToken: tokenSet.refreshToken,
                      expiresAt: formatEpochIso(tokenSet.accessTokenExpiresAt),
                      refreshTokenExpiresAt: formatEpochIso(tokenSet.refreshTokenExpiresAt),
                      clientId,
                      login: account.login,
                      avatarUrl: account.avatarUrl,
                      state: "connected",
                      repositories: account.repositories,
                    };
                    const saved = yield* upsertAccount(nextAccount, {
                      makeDefault: storedAccounts().length === 0,
                    }).pipe(Effect.result);
                    pendingDevice = null;
                    if (Result.isFailure(saved)) {
                      lastError = redactGitHubSecrets(saved.failure.message);
                      changed();
                      return null;
                    }
                    lastError = null;
                    expiredState = false;
                    changed();
                    return accountKeyOf(nextAccount);
                  }),
                );
                if (committedKey && apiUrl) {
                  yield* Effect.forkIn(
                    renewBotTokensForAccount(committedKey).pipe(Effect.ignore),
                    scope,
                  );
                }
              }).pipe(
                Effect.catch((error) =>
                  Effect.sync(() => {
                    if (abort.signal.aborted || pendingDevice?.abort !== abort) return;
                    pendingDevice = null;
                    const cause =
                      error && typeof error === "object" && "cause" in error
                        ? (error as { cause?: unknown }).cause
                        : error;
                    const msg =
                      cause instanceof Error
                        ? cause.message
                        : error instanceof Error
                          ? error.message
                          : "GitHub device sign-in did not complete.";
                    expiredState = /expired/iu.test(msg);
                    lastError = redactGitHubSecrets(msg);
                    changed();
                  }),
                ),
              ),
              scope,
            );
            pendingDevice = { code, clientId, abort, fiber: pollFiber };
            changed();
            return snapshot();
          }
          case "cancelDeviceFlow": {
            yield* cancelPendingDeviceFlow();
            lastError = null;
            changed();
            return snapshot();
          }
          case "setAgentRepos": {
            if (!record) return yield* refused("Connect GitHub first.");
            const cleaned = [
              ...new Set(
                input.repositories
                  .map((repo) => repo.trim())
                  .filter((repo) => SAFE_REPO_RE.test(repo)),
              ),
            ];
            const nextAgentRepos: Record<string, ReadonlyArray<string>> = {
              ...record.agentRepos,
              [input.agentId]: cleaned,
            };
            yield* persist({ ...record, agentRepos: nextAgentRepos }).pipe(
              Effect.mapError(() => refused("Could not save per-bot GitHub repositories.")),
            );
            invokeListeners(accessChangeListeners, {
              kind: "agentRepos",
              agentId: input.agentId,
            });
            changed();
            return snapshot();
          }
          case "setWebhookSecret": {
            if (!record) return yield* refused("Connect GitHub first.");
            const secret = input.secret.trim() || null;
            if (secret) registerSecret(secret);
            yield* persist({ ...record, webhookSecret: secret }).pipe(
              Effect.mapError(() => refused("Could not save webhook secret.")),
            );
            changed();
            return snapshot();
          }
          case "refresh": {
            if (!record) return snapshot();
            const targetLogin = input.login?.trim().toLowerCase();
            const currentAccounts = storedAccounts();
            const updatedAccounts: StoredGitHubAccount[] = [];
            const changedEvents: GitHubAccessChangeEvent[] = [];
            let firstError: OpenBotChannelError | null = null;

            for (const entry of currentAccounts) {
              if (targetLogin && entry.login.toLowerCase() !== targetLogin) {
                updatedAccounts.push(entry);
                continue;
              }
              const entryKey = accountKeyOf(entry);
              let activeToken = entry.token;
              let nextRefresh = entry.refreshToken ?? null;
              let nextExpiresAt = entry.expiresAt ?? null;
              let nextRefreshExpiresAt = entry.refreshTokenExpiresAt ?? null;
              let refreshRejected = false;

              if (entry.refreshToken && canRefresh(entry)) {
                const clientId = entry.clientId ?? resolveGitHubDeviceClientId(undefined, env);
                if (clientId) {
                  const refreshed = yield* refreshGitHubToken({
                    clientId,
                    refreshToken: entry.refreshToken,
                    fetch: httpFetch,
                    now: nowMs,
                  }).pipe(Effect.result);
                  if (Result.isSuccess(refreshed)) {
                    const tokens = refreshed.success;
                    registerSecret(tokens.accessToken);
                    registerSecret(tokens.refreshToken);
                    activeToken = tokens.accessToken;
                    nextRefresh = tokens.refreshToken ?? entry.refreshToken;
                    nextExpiresAt =
                      formatEpochIso(tokens.accessTokenExpiresAt) ?? entry.expiresAt ?? null;
                    nextRefreshExpiresAt = tokens.refreshToken
                      ? formatEpochIso(tokens.refreshTokenExpiresAt)
                      : (entry.refreshTokenExpiresAt ?? null);
                  } else if (isRefreshRejectedError(refreshed.failure.cause)) {
                    refreshRejected = true;
                    nextRefresh = null;
                    nextRefreshExpiresAt = null;
                    const now = nowMs();
                    const prevExp = parseExpiresAtMs(entry.expiresAt);
                    nextExpiresAt = formatEpochIso(Math.min(prevExp ?? now, now));
                  }
                }
              }

              if (refreshRejected) {
                firstError ??= refused(
                  "GitHub authorization expired. Reconnect GitHub to continue.",
                );
                runtimes.get(entryKey)?.botTokens?.clear();
                updatedAccounts.push({
                  ...entry,
                  refreshToken: null,
                  refreshTokenExpiresAt: null,
                  expiresAt: nextExpiresAt,
                  state: "expired",
                });
                changedEvents.push({
                  kind: "accountExpired",
                  login: entry.login,
                  accountKey: entryKey,
                });
                continue;
              }

              const fetched = yield* fetchAccount(activeToken).pipe(
                Effect.map((acc) => ({ ok: true as const, acc })),
                Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
              );
              if (!fetched.ok) {
                firstError ??= fetched.error;
                runtimes.get(entryKey)?.botTokens?.clear();
                updatedAccounts.push({ ...entry, state: "expired" });
                changedEvents.push({
                  kind: "accountExpired",
                  login: entry.login,
                  accountKey: entryKey,
                });
              } else {
                const nextUserId = fetched.acc.userId ?? entry.userId ?? null;
                const updatedEntry: StoredGitHubAccount = {
                  ...entry,
                  ...(nextUserId !== null ? { userId: nextUserId } : {}),
                  token: activeToken,
                  ...(nextRefresh ? { refreshToken: nextRefresh } : {}),
                  ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
                  ...(nextRefreshExpiresAt ? { refreshTokenExpiresAt: nextRefreshExpiresAt } : {}),
                  login: fetched.acc.login,
                  avatarUrl: fetched.acc.avatarUrl,
                  state: "connected",
                  repositories: fetched.acc.repositories,
                };
                updatedAccounts.push(updatedEntry);
                if (activeToken !== entry.token) {
                  changedEvents.push({
                    kind: "tokenChanged",
                    login: updatedEntry.login,
                    accountKey: accountKeyOf(updatedEntry),
                  });
                }
              }
            }

            const nextDefault =
              (record.defaultUserId != null
                ? updatedAccounts.find((a) => a.userId === record?.defaultUserId)
                : undefined) ??
              (record.defaultLogin
                ? updatedAccounts.find(
                    (a) => a.login.toLowerCase() === record?.defaultLogin?.toLowerCase(),
                  )
                : undefined) ??
              updatedAccounts[0];
            if (firstError && updatedAccounts.every((a) => a.state === "expired")) {
              lastError = redactGitHubSecrets(firstError.message);
              yield* persist({
                ...record,
                ...(nextDefault
                  ? {
                      defaultLogin: nextDefault.login,
                      defaultUserId: nextDefault.userId ?? null,
                    }
                  : {}),
                accounts: updatedAccounts,
              }).pipe(Effect.ignore);
              for (const ev of changedEvents) invokeListeners(accessChangeListeners, ev);
              changed();
              return yield* firstError;
            }
            lastError = firstError ? redactGitHubSecrets(firstError.message) : null;
            expiredState = false;
            yield* persist({
              ...record,
              ...(nextDefault
                ? {
                    defaultLogin: nextDefault.login,
                    defaultUserId: nextDefault.userId ?? null,
                  }
                : {}),
              accounts: updatedAccounts,
            }).pipe(Effect.mapError(() => refused("Could not update GitHub connection.")));
            for (const ev of changedEvents) invokeListeners(accessChangeListeners, ev);
            changed();
            return snapshot();
          }
          case "disconnect": {
            generation += 1;
            yield* cancelPendingDeviceFlow();
            for (const runtime of runtimes.values()) {
              runtime.botTokens?.clear();
            }
            runtimes.clear();
            lastError = null;
            expiredState = false;
            yield* persist(null).pipe(Effect.ignore);
            invokeListeners(accessChangeListeners, { kind: "disconnected" });
            invokeDisconnectListeners(disconnectListeners);
            changed();
            return snapshot();
          }
        }
      }),
    );
  });

  const agentEnvironment = (
    agentId?: string,
    inherited: NodeJS.ProcessEnv = process.env,
    gitConfig: "parameters" | "count" = "parameters",
  ): Readonly<Record<string, string>> => {
    const primary = defaultAccount();
    if (!primary || accessTokenExpired(primary)) return {};
    if (agentId !== undefined && record?.agentRepos) {
      const explicit = record.agentRepos[agentId];
      if (explicit !== undefined && explicit.length === 0) {
        return {};
      }
    }
    const ghConfigDir = path.join(cliDir, "gh");
    const tokenFile = shellQuote(path.join(cliDir, "token").replaceAll("\\", "/"));
    const repositoriesFile = shellQuote(path.join(cliDir, "repositories").replaceAll("\\", "/"));
    const ownersFile = shellQuote(path.join(cliDir, "owners").replaceAll("\\", "/"));
    const inheritedGitConfig = inherited.GIT_CONFIG_PARAMETERS;
    const first = gitConfigCount(inherited.GIT_CONFIG_COUNT);
    const ownGhConfig =
      inherited.GH_CONFIG_DIR === undefined
        ? "unset GH_CONFIG_DIR"
        : `GH_CONFIG_DIR=${shellQuote(inherited.GH_CONFIG_DIR)}; export GH_CONFIG_DIR`;
    const ownGitConfig =
      gitConfig === "count"
        ? `GIT_CONFIG_COUNT=${first}; export GIT_CONFIG_COUNT`
        : ownGitConfigParameters(inheritedGitConfig);
    const helper = [
      '!f() { test "$1" = get || exit 0; p=; s=; h=; u=',
      "while IFS='=' read -r k v; do case $k in (path) p=$v;; (protocol) s=$v;; (host) h=$v;; (username) u=$v;; esac; done",
      `t=; test -n "$p" && t=$(awk -F '\\t' -v r="$p" 'BEGIN { sub(/\\/+$/, "", r); sub(/\\.git$/, "", r) } tolower($1) == tolower(r) { print $2; exit }' ${repositoriesFile} 2>/dev/null)`,
      `test -n "$t" || { o=$({ printf 'protocol=%s\\nhost=%s\\n' "$s" "$h"; test -z "$p" || printf 'path=%s\\n' "$p"; test -z "$u" || printf 'username=%s\\n' "$u"; echo; } | (${ownGhConfig}; ${ownGitConfig}; GIT_ASKPASS= SSH_ASKPASS= GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never exec git credential fill) 2>/dev/null) || o=`,
      "c=$(printf '%s\\n' \"$o\" | while IFS= read -r l; do case $l in (username=?*|password=?*) printf '%s\\n' \"$l\";; esac; done)",
      "case $c in (*password=*) printf '%s\\n' \"$c\"; exit 0;; esac; }",
      `test -n "$t" || { test -z "$p" || t=$(awk -F '\\t' -v r="\${p%%/*}" 'tolower($1) == tolower(r) { print $2; exit }' ${ownersFile} 2>/dev/null); }`,
      "echo username=x-access-token; printf 'password='",
      `if test -n "$t"; then printf '%s' "$t"; else cat ${tokenFile}; fi; echo; }; f`,
    ].join("; ");
    const settings: readonly (readonly [string, string])[] = [
      [GIT_CREDENTIAL_KEY, ""],
      [GIT_CREDENTIAL_KEY, helper],
      [GIT_USE_HTTP_PATH_KEY, "true"],
    ];
    if (gitConfig === "count") {
      return {
        GH_CONFIG_DIR: ghConfigDir,
        GIT_CONFIG_COUNT: String(first + settings.length),
        ...Object.fromEntries(
          settings.flatMap(([configKey, configValue], offset) => [
            [`GIT_CONFIG_KEY_${first + offset}`, configKey],
            [`GIT_CONFIG_VALUE_${first + offset}`, configValue],
          ]),
        ),
      };
    }
    return {
      GH_CONFIG_DIR: ghConfigDir,
      GIT_CONFIG_PARAMETERS: [
        ...(inheritedGitConfig ? [inheritedGitConfig] : []),
        ...settings.map(([configKey, configValue]) => gitConfigParameter(configKey, configValue)),
      ].join(" "),
    };
  };

  const syncTokenLookup = (account: StoredGitHubAccount | null): string | null => {
    if (!account || account.state === "expired") return null;
    if (accessTokenExpired(account)) {
      if (canRefresh(account)) {
        runFork(
          Effect.forkIn(
            refreshAccountDeduplicated(accountKeyOf(account)).pipe(Effect.asVoid, Effect.ignore),
            scope,
          ),
        );
      }
      return null;
    }
    if (needsRefresh(account)) {
      runFork(
        Effect.forkIn(
          refreshAccountDeduplicated(accountKeyOf(account)).pipe(Effect.asVoid, Effect.ignore),
          scope,
        ),
      );
    }
    return account.token;
  };

  const activeTokens = (): ReadonlySet<string> => {
    const tokens = new Set<string>();
    for (const account of connectedAccounts()) {
      if (!accessTokenExpired(account)) tokens.add(account.token);
      const botTokens = runtimes.get(accountKeyOf(account))?.botTokens;
      if (botTokens) {
        for (const [, botToken] of botTokens.entries()) {
          tokens.add(botToken);
        }
      }
    }
    return tokens;
  };

  return {
    snapshot,
    pages,
    available: () => resolveGitHubAppConfig(env) !== null,
    catalog,
    options,
    repositoryOptions,
    restRequest,
    action,
    workflowApi,
    repositoryTokens,
    renewBotTokens: renewDueBotTokens,
    checkRefresh,
    canRead,
    refused: refusedToken,
    activeTokens,
    login: () => defaultAccount()?.login ?? null,
    accountKeyForRepo: (repoFullName?: string | null, login?: string | null): string | null => {
      const account = accountForRepo(repoFullName, login);
      return account ? accountKeyOf(account) : null;
    },
    token: (login?: string) => syncTokenLookup(accountForRepo(undefined, login)),
    tokenForRepo: (repoFullName: string) => syncTokenLookup(accountForRepo(repoFullName)),
    botTokenForRepo,
    repositoryToken,
    accessToken: (login?: string) =>
      ensureFreshAccount(accountForRepo(undefined, login)).pipe(
        Effect.map((account) => account?.token ?? null),
      ),
    accessTokenForRepo: (repoFullName: string) =>
      ensureFreshAccount(accountForRepo(repoFullName)).pipe(
        Effect.map((account) => account?.token ?? null),
      ),
    accounts: () =>
      storedAccounts().map((a) => ({
        ...(a.userId != null ? { userId: a.userId } : {}),
        login: a.login,
        avatarUrl: a.avatarUrl,
        state: a.state,
        repositories: a.repositories,
      })),
    allowedReposForAgent: (agentId: string): ReadonlyArray<string> => {
      const connected = connectedAccounts();
      if (!record || connected.length === 0) return [];
      const explicit = record.agentRepos?.[agentId];
      if (explicit !== undefined) return [...explicit];
      return mergeRepositories(connected).map((repo) => repo.fullName);
    },
    agentEnvironment,
    cliEnvironment: (): Readonly<Record<string, string>> => agentEnvironment(),
    onDisconnect: (listener: () => void) => {
      disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
    onAccessChange: (listener: (event: GitHubAccessChangeEvent) => void) => {
      accessChangeListeners.add(listener);
      return () => {
        accessChangeListeners.delete(listener);
      };
    },
    verifyWebhook: (body: Uint8Array, signatureHeader: string | undefined) => {
      if (!record?.webhookSecret) return false;
      return verifyGitHubWebhookSignature(record.webhookSecret, body, signatureHeader);
    },
  };
});

export type BotGitHub = Effect.Success<ReturnType<typeof makeBotGitHub>>;
