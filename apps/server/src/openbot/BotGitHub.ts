// oxlint-disable effecttsgo/node-builtin-import -- HMAC signature verification requires node:crypto timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import {
  OpenBotChannelError,
  type OpenBotGitHubAction,
  type OpenBotGitHubRepository,
  type OpenBotGitHubSnapshot,
} from "@t3tools/contracts";
import {
  createGitHubRest,
  pollGitHubDeviceToken,
  redactSecrets,
  refreshGitHubToken,
  requestGitHubDeviceCode,
  type GitHubDeviceCode,
  type WorkflowGitHubApi,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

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

interface StoredGitHubRepository extends OpenBotGitHubRepository {
  readonly canWrite?: boolean | undefined;
}

interface StoredGitHubRecord {
  readonly token: string;
  readonly refreshToken?: string | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly clientId?: string | null | undefined;
  readonly webhookSecret: string | null;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly repositories: ReadonlyArray<StoredGitHubRepository>;
  readonly agentRepos?: Readonly<Record<string, ReadonlyArray<string>>> | undefined;
}

const DEFAULT_GITHUB_DEVICE_CLIENT_ID = "Iv23liOpenBotConnector";
const MAX_REPO_PAGES = 5;
const SAFE_MIRROR_HOSTS = new Set([
  "cdn.discordapp.com",
  "media.discordapp.net",
  "files.slack.com",
  "api.telegram.org",
  "github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
]);

const SAFE_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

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

const invokeDisconnectListeners = (listeners: ReadonlySet<() => void>) => {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener errors must never disrupt disconnect cleanup.
    }
  }
};

export const makeBotGitHub = Effect.fn("OpenBot.github")(function* (
  stateDir: string,
  changed: () => void,
  httpFetch: typeof fetch = fetch,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scope = yield* Effect.scope;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-github-key", 32);
  const cipher = routineCipher(key);
  const filePath = path.join(stateDir, "openbot-github.json");
  const cliDir = path.join(stateDir, "openbot-github-cli");
  const lock = Semaphore.makeUnsafe(1);
  const disconnectListeners = new Set<() => void>();

  let record: StoredGitHubRecord | null = null;
  let lastError: string | null = null;
  let pendingDevice: {
    readonly code: GitHubDeviceCode;
    readonly clientId: string;
    readonly abort: AbortController;
    readonly fiber: Fiber.Fiber<void, never> | null;
  } | null = null;
  let expiredState = false;

  if (yield* fs.exists(filePath)) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      record = yield* Effect.try({
        try: () => {
          const envelope = parseJsonUnknown(raw) as { version?: number; record?: string };
          if (envelope.version !== 1 || typeof envelope.record !== "string") return null;
          const plain = cipher.decrypt(Buffer.from(envelope.record, "base64"));
          const parsed = parseJsonUnknown(plain) as Partial<StoredGitHubRecord>;
          if (typeof parsed.token !== "string" || typeof parsed.login !== "string") return null;
          return {
            token: parsed.token,
            ...(typeof parsed.refreshToken === "string"
              ? { refreshToken: parsed.refreshToken }
              : {}),
            ...(typeof parsed.expiresAt === "string" ? { expiresAt: parsed.expiresAt } : {}),
            ...(typeof parsed.clientId === "string" ? { clientId: parsed.clientId } : {}),
            webhookSecret: typeof parsed.webhookSecret === "string" ? parsed.webhookSecret : null,
            login: parsed.login,
            avatarUrl: typeof parsed.avatarUrl === "string" ? parsed.avatarUrl : null,
            repositories: Array.isArray(parsed.repositories)
              ? parsed.repositories
                  .filter(
                    (repo): repo is StoredGitHubRepository =>
                      repo != null &&
                      typeof repo.fullName === "string" &&
                      typeof repo.private === "boolean",
                  )
                  .map((repo) => ({
                    fullName: repo.fullName,
                    private: repo.private,
                    ...(typeof repo.canWrite === "boolean" ? { canWrite: repo.canWrite } : {}),
                  }))
              : [],
            ...(parsed.agentRepos &&
            typeof parsed.agentRepos === "object" &&
            !Array.isArray(parsed.agentRepos)
              ? {
                  agentRepos: Object.fromEntries(
                    Object.entries(parsed.agentRepos)
                      .filter(([, repos]) => Array.isArray(repos))
                      .map(([agentId, repos]) => [
                        agentId,
                        repos.filter(
                          (item): item is string =>
                            typeof item === "string" && SAFE_REPO_RE.test(item.trim()),
                        ),
                      ]),
                  ),
                }
              : {}),
          };
        },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
    }
  }

  const syncCliCredentials = Effect.fn("OpenBot.githubSyncCliCredentials")(function* (
    next: StoredGitHubRecord | null,
  ) {
    if (!next) {
      yield* fs.remove(cliDir, { recursive: true, force: true }).pipe(Effect.ignore);
      return;
    }
    const ghDir = path.join(cliDir, "gh");
    yield* fs.makeDirectory(ghDir, { recursive: true }).pipe(Effect.ignore);
    yield* fs.chmod(cliDir, 0o700).pipe(Effect.ignore);
    yield* fs.chmod(ghDir, 0o700).pipe(Effect.ignore);
    const hostsYaml = [
      "github.com:",
      `  user: ${next.login}`,
      `  oauth_token: ${next.token}`,
      "  git_protocol: https",
      "",
    ].join("\n");
    const hostsPath = path.join(ghDir, "hosts.yml");
    const tokenPath = path.join(cliDir, "token");
    yield* fs.writeFileString(hostsPath, hostsYaml).pipe(Effect.ignore);
    yield* fs.chmod(hostsPath, 0o600).pipe(Effect.ignore);
    yield* fs.writeFileString(tokenPath, next.token).pipe(Effect.ignore);
    yield* fs.chmod(tokenPath, 0o600).pipe(Effect.ignore);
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
    const encrypted = cipher.encrypt(encodeJsonUnknown(next)).toString("base64");
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, encodeJsonUnknown({ version: 1, record: encrypted }));
    record = next;
    yield* syncCliCredentials(next);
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
    })) as { login?: unknown; avatar_url?: unknown };
    if (typeof user.login !== "string" || user.login.length === 0) {
      return yield* refused("GitHub did not return an account login.");
    }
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
        const key = item.full_name.toLowerCase();
        if (seenRepos.has(key)) continue;
        seenRepos.add(key);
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
      login: user.login,
      avatarUrl: typeof user.avatar_url === "string" ? user.avatar_url : null,
      repositories,
    };
  });

  const snapshot = (): OpenBotGitHubSnapshot => ({
    connected: record !== null,
    state: record
      ? "connected"
      : pendingDevice
        ? "pending"
        : expiredState
          ? "expired"
          : "disconnected",
    login: record?.login ?? null,
    avatarUrl: record?.avatarUrl ?? null,
    ...(pendingDevice
      ? {
          userCode: pendingDevice.code.userCode,
          verificationUri: pendingDevice.code.verificationUri,
        }
      : { userCode: null, verificationUri: null }),
    webhookSecretSet: Boolean(record?.webhookSecret),
    webhookPath: OPENBOT_GITHUB_WEBHOOK_PATH,
    repositories: (record?.repositories ?? []).map((repo) => ({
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
  });

  const catalog = () =>
    Effect.sync(() => ({
      connected: record !== null,
      login: record?.login ?? null,
      repositories: (record?.repositories ?? []).map((repo) => ({
        fullName: repo.fullName,
        private: repo.private,
        canWrite: repo.canWrite === true,
        events: [...OPENBOT_GITHUB_TRIGGER_EVENTS],
      })),
    }));

  const options = Effect.fn("OpenBot.githubOptions")(function* (rawRepo: string) {
    const repo = rawRepo.trim();
    if (!record || !SAFE_REPO_RE.test(repo)) {
      return { labels: [] as string[], assignees: [] as string[] };
    }
    const [owner, name] = repo.split("/");
    if (!owner || !name) {
      return { labels: [] as string[], assignees: [] as string[] };
    }
    const headers = githubHeaders(record.token);
    const encodedOwner = encodeURIComponent(owner);
    const encodedName = encodeURIComponent(name);

    const fetchJsonArray = (url: string) =>
      Effect.tryPromise({
        try: async () => {
          const res = await httpFetch(url, { headers });
          if (!res.ok) return [] as unknown[];
          const data: unknown = await res.json();
          return Array.isArray(data) ? data : ([] as unknown[]);
        },
        catch: () => [] as unknown[],
      }).pipe(Effect.orElseSucceed(() => [] as unknown[]));

    const [rawLabels, rawAssignees] = yield* Effect.all([
      fetchJsonArray(
        `https://api.github.com/repos/${encodedOwner}/${encodedName}/labels?per_page=100`,
      ),
      fetchJsonArray(
        `https://api.github.com/repos/${encodedOwner}/${encodedName}/assignees?per_page=100`,
      ),
    ]);

    const labels = rawLabels
      .map((item) =>
        item != null &&
        typeof item === "object" &&
        typeof (item as { name?: unknown }).name === "string"
          ? String((item as { name: string }).name).trim()
          : "",
      )
      .filter((value) => value.length > 0);
    const assignees = rawAssignees
      .map((item) =>
        item != null &&
        typeof item === "object" &&
        typeof (item as { login?: unknown }).login === "string"
          ? String((item as { login: string }).login).trim()
          : "",
      )
      .filter((value) => value.length > 0);

    return { labels, assignees };
  });

  const restRequest = Effect.fn("OpenBot.githubRestRequest")(function* (input: {
    readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    readonly apiPath: string;
    readonly body?: unknown;
  }) {
    if (!record) return yield* refused("GitHub is not connected.");
    const url = input.apiPath.startsWith("https://")
      ? input.apiPath
      : `https://api.github.com${input.apiPath.startsWith("/") ? input.apiPath : `/${input.apiPath}`}`;
    const headers: Record<string, string> = {
      ...githubHeaders(record.token),
      ...(input.body !== undefined ? { "Content-Type": "application/json" } : {}),
    };
    const response = yield* Effect.tryPromise({
      try: () =>
        httpFetch(url, {
          method: input.method,
          headers,
          ...(input.body !== undefined ? { body: encodeJsonUnknown(input.body) } : {}),
        }),
      catch: () => refused("Could not reach GitHub API."),
    });
    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => refused("Could not read response from GitHub API."),
    });
    if (!response.ok) {
      return yield* refused(
        `GitHub API request failed (HTTP ${response.status}): ${redactSecrets(text.slice(0, 300))}`,
      );
    }
    if (!text.trim()) return null;
    return yield* Effect.try({
      try: () => parseJsonUnknown(text),
      catch: () => refused("Invalid JSON response from GitHub API."),
    }).pipe(Effect.orElseSucceed(() => text));
  });

  const downloadMirrorAttachment = (url: string, maxBytes: number): Promise<Uint8Array | null> =>
    (async () => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:") return null;
        if (!SAFE_MIRROR_HOSTS.has(parsed.hostname.toLowerCase())) return null;
        const res = await httpFetch(parsed.href, { redirect: "error" });
        if (!res.ok) return null;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength === 0 || buf.byteLength > maxBytes) return null;
        return buf;
      } catch {
        return null;
      }
    })();

  const workflowApi: WorkflowGitHubApi = createGitHubRest({
    fetch: httpFetch,
    tokens: () => Effect.succeed(record ? { user: record.token, bot: record.token } : null),
    download: (url, maxBytes) =>
      Effect.promise(
        async () => (await downloadMirrorAttachment(url, maxBytes)) ?? new Uint8Array(),
      ),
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

  yield* Effect.addFinalizer(() => cancelPendingDeviceFlow().pipe(Effect.ignore));

  const action = Effect.fn("OpenBot.githubAction")(function* (
    input: OpenBotGitHubAction,
  ): Effect.fn.Return<OpenBotGitHubSnapshot, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "connect": {
            yield* cancelPendingDeviceFlow();
            const token = input.token.trim();
            if (!token) return yield* refused("GitHub token is required.");
            const account = yield* fetchAccount(token).pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  lastError = redactSecrets(error.message);
                  changed();
                }),
              ),
            );
            lastError = null;
            expiredState = false;
            const webhookSecret =
              input.webhookSecret !== undefined
                ? input.webhookSecret.trim() || null
                : (record?.webhookSecret ?? null);
            yield* persist({
              token,
              webhookSecret,
              login: account.login,
              avatarUrl: account.avatarUrl,
              repositories: account.repositories,
              ...(record?.agentRepos ? { agentRepos: record.agentRepos } : {}),
            }).pipe(Effect.mapError(() => refused("Could not save GitHub connection.")));
            changed();
            return snapshot();
          }
          case "startDeviceFlow": {
            yield* cancelPendingDeviceFlow();
            const clientId = input.clientId?.trim() || DEFAULT_GITHUB_DEVICE_CLIENT_ID;
            const abort = makeDeviceFlowController();
            const code = yield* requestGitHubDeviceCode({
              clientId,
              fetch: httpFetch,
              signal: abort.signal,
            }).pipe(
              Effect.mapError((error) => {
                const msg = redactSecrets(error.message || "Could not start GitHub sign-in.");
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
                  signal: abort.signal,
                });
                const account = yield* fetchAccount(tokenSet.accessToken);
                yield* lock.withPermit(
                  Effect.gen(function* () {
                    pendingDevice = null;
                    lastError = null;
                    expiredState = false;
                    yield* persist({
                      token: tokenSet.accessToken,
                      refreshToken: tokenSet.refreshToken,
                      expiresAt:
                        tokenSet.accessTokenExpiresAt !== null
                          ? DateTime.formatIso(DateTime.makeUnsafe(tokenSet.accessTokenExpiresAt))
                          : null,
                      clientId,
                      webhookSecret: record?.webhookSecret ?? null,
                      login: account.login,
                      avatarUrl: account.avatarUrl,
                      repositories: account.repositories,
                      ...(record?.agentRepos ? { agentRepos: record.agentRepos } : {}),
                    }).pipe(Effect.ignore);
                    changed();
                  }),
                );
              }).pipe(
                Effect.catch((error) =>
                  Effect.sync(() => {
                    if (abort.signal.aborted) return;
                    pendingDevice = null;
                    const msg =
                      error instanceof Error
                        ? error.message
                        : "GitHub device sign-in did not complete.";
                    expiredState = /expired/iu.test(msg);
                    lastError = redactSecrets(msg);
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
            changed();
            return snapshot();
          }
          case "setWebhookSecret": {
            if (!record) return yield* refused("Connect GitHub first.");
            const secret = input.secret.trim() || null;
            yield* persist({ ...record, webhookSecret: secret }).pipe(
              Effect.mapError(() => refused("Could not save webhook secret.")),
            );
            changed();
            return snapshot();
          }
          case "refresh": {
            if (!record) return snapshot();
            let activeToken = record.token;
            if (record.refreshToken && record.clientId) {
              const refreshed = yield* refreshGitHubToken({
                clientId: record.clientId,
                refreshToken: record.refreshToken,
                fetch: httpFetch,
              }).pipe(Effect.orElseSucceed(() => null));
              if (refreshed) {
                activeToken = refreshed.accessToken;
                record = {
                  ...record,
                  token: refreshed.accessToken,
                  refreshToken: refreshed.refreshToken ?? record.refreshToken,
                  expiresAt:
                    refreshed.accessTokenExpiresAt !== null
                      ? DateTime.formatIso(DateTime.makeUnsafe(refreshed.accessTokenExpiresAt))
                      : record.expiresAt,
                };
              }
            }
            const account = yield* fetchAccount(activeToken).pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  lastError = redactSecrets(error.message);
                  changed();
                }),
              ),
            );
            lastError = null;
            expiredState = false;
            yield* persist({
              ...record,
              token: activeToken,
              login: account.login,
              avatarUrl: account.avatarUrl,
              repositories: account.repositories,
            }).pipe(Effect.mapError(() => refused("Could not update GitHub connection.")));
            changed();
            return snapshot();
          }
          case "disconnect": {
            yield* cancelPendingDeviceFlow();
            lastError = null;
            expiredState = false;
            yield* persist(null).pipe(Effect.ignore);
            invokeDisconnectListeners(disconnectListeners);
            changed();
            return snapshot();
          }
        }
      }),
    );
  });

  return {
    snapshot,
    catalog,
    options,
    restRequest,
    action,
    workflowApi,
    login: () => record?.login ?? null,
    token: () => record?.token ?? null,
    allowedReposForAgent: (agentId: string): ReadonlyArray<string> => {
      if (!record) return [];
      const explicit = record.agentRepos?.[agentId];
      if (explicit !== undefined) return [...explicit];
      return record.repositories.map((repo) => repo.fullName);
    },
    cliEnvironment: (): Readonly<Record<string, string>> =>
      record
        ? {
            GH_CONFIG_DIR: path.join(cliDir, "gh"),
            GH_TOKEN: record.token,
          }
        : {},
    onDisconnect: (listener: () => void) => {
      disconnectListeners.add(listener);
      return () => {
        disconnectListeners.delete(listener);
      };
    },
    verifyWebhook: (body: Uint8Array, signatureHeader: string | undefined) => {
      if (!record?.webhookSecret) return false;
      return verifyGitHubWebhookSignature(record.webhookSecret, body, signatureHeader);
    },
  };
});

export type BotGitHub = Effect.Success<ReturnType<typeof makeBotGitHub>>;
