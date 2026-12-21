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

interface StoredGitHubAccount {
  readonly token: string;
  readonly refreshToken?: string | null | undefined;
  readonly expiresAt?: string | null | undefined;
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
  readonly clientId?: string | null | undefined;
  readonly webhookSecret: string | null;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly repositories: ReadonlyArray<StoredGitHubRepository>;
  readonly defaultLogin?: string | undefined;
  readonly accounts?: ReadonlyArray<StoredGitHubAccount> | undefined;
  readonly agentRepos?: Readonly<Record<string, ReadonlyArray<string>>> | undefined;
}

export const DEFAULT_GITHUB_DEVICE_CLIENT_ID = "Iv23lik5pzHz70cb0RUL";
const GITHUB_DEVICE_CLIENT_ID_PATTERN = /^[A-Za-z0-9.]+$/u;

export const resolveGitHubDeviceClientId = (
  override?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null => {
  const candidate =
    override?.trim() || env.OPENBOT_GITHUB_CLIENT_ID?.trim() || DEFAULT_GITHUB_DEVICE_CLIENT_ID;
  return GITHUB_DEVICE_CLIENT_ID_PATTERN.test(candidate) ? candidate : null;
};
const MAX_REPO_PAGES = 5;
const ATTACHMENT_REDIRECT_LIMIT = 3;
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

const SAFE_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u;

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

const invokeDisconnectListeners = (listeners: ReadonlySet<() => void>) => {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener errors must never disrupt disconnect cleanup.
    }
  }
};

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
  const seen = new Set<string>();

  if (Array.isArray(raw.accounts)) {
    for (const entry of raw.accounts) {
      if (
        entry != null &&
        typeof entry.token === "string" &&
        entry.token.length > 0 &&
        typeof entry.login === "string" &&
        entry.login.length > 0
      ) {
        const key = entry.login.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        accounts.push({
          token: entry.token,
          ...(typeof entry.refreshToken === "string" ? { refreshToken: entry.refreshToken } : {}),
          ...(typeof entry.expiresAt === "string" ? { expiresAt: entry.expiresAt } : {}),
          ...(typeof entry.clientId === "string" ? { clientId: entry.clientId } : {}),
          login: entry.login,
          avatarUrl: typeof entry.avatarUrl === "string" ? entry.avatarUrl : null,
          state: entry.state === "expired" ? "expired" : "connected",
          repositories: parseRepos(entry.repositories),
        });
      }
    }
  }

  // Backward-compatible upgrade from legacy single-account files.
  if (accounts.length === 0 && typeof raw.token === "string" && typeof raw.login === "string") {
    accounts.push({
      token: raw.token,
      ...(typeof raw.refreshToken === "string" ? { refreshToken: raw.refreshToken } : {}),
      ...(typeof raw.expiresAt === "string" ? { expiresAt: raw.expiresAt } : {}),
      ...(typeof raw.clientId === "string" ? { clientId: raw.clientId } : {}),
      login: raw.login,
      avatarUrl: typeof raw.avatarUrl === "string" ? raw.avatarUrl : null,
      state: "connected",
      repositories: parseRepos(raw.repositories),
    });
  }

  if (accounts.length === 0) return null;

  const defaultAccount =
    (typeof raw.defaultLogin === "string"
      ? accounts.find((a) => a.login.toLowerCase() === raw.defaultLogin!.toLowerCase())
      : undefined) ?? accounts[0]!;

  const orderedAccounts = [
    defaultAccount,
    ...accounts.filter((a) => a.login.toLowerCase() !== defaultAccount.login.toLowerCase()),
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
    ...(defaultAccount.clientId ? { clientId: defaultAccount.clientId } : {}),
    webhookSecret: typeof raw.webhookSecret === "string" ? raw.webhookSecret : null,
    login: defaultAccount.login,
    avatarUrl: defaultAccount.avatarUrl,
    repositories: mergeRepositories(orderedAccounts),
    defaultLogin: defaultAccount.login,
    accounts: orderedAccounts,
    ...(agentRepos ? { agentRepos } : {}),
  };
};

const extractRepoFromApiPath = (apiPath: string): string | null => {
  const match = /(?:^|\/)repos\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)(?:\/|$|\?)/u.exec(apiPath);
  return match?.[1] ?? null;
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
          return normalizeStoredRecord(parsed);
        },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
    }
  }

  const storedAccounts = (): ReadonlyArray<StoredGitHubAccount> => record?.accounts ?? [];

  const defaultAccount = (): StoredGitHubAccount | null => {
    const accounts = storedAccounts();
    if (accounts.length === 0) return null;
    if (record?.defaultLogin) {
      const found = accounts.find(
        (a) => a.login.toLowerCase() === record!.defaultLogin!.toLowerCase(),
      );
      if (found) return found;
    }
    return accounts[0] ?? null;
  };

  const accountForRepo = (
    repoFullName?: string | null,
    login?: string | null,
  ): StoredGitHubAccount | null => {
    const accounts = storedAccounts();
    if (accounts.length === 0) return null;
    if (login) {
      const byLogin = accounts.find((a) => a.login.toLowerCase() === login.toLowerCase());
      if (byLogin) return byLogin;
    }
    if (repoFullName) {
      const needle = repoFullName.trim().toLowerCase();
      const exactWrite = accounts.find((a) =>
        a.repositories.some((r) => r.fullName.toLowerCase() === needle && r.canWrite),
      );
      if (exactWrite) return exactWrite;
      const exact = accounts.find((a) =>
        a.repositories.some((r) => r.fullName.toLowerCase() === needle),
      );
      if (exact) return exact;
      const owner = needle.split("/")[0];
      if (owner) {
        const byOwner = accounts.find((a) => a.login.toLowerCase() === owner);
        if (byOwner) return byOwner;
      }
    }
    return defaultAccount();
  };

  const syncCliCredentials = Effect.fn("OpenBot.githubSyncCliCredentials")(function* (
    next: StoredGitHubRecord | null,
  ) {
    if (!next || !next.accounts || next.accounts.length === 0) {
      yield* fs.remove(cliDir, { recursive: true, force: true }).pipe(Effect.ignore);
      return;
    }
    const ghDir = path.join(cliDir, "gh");
    yield* fs.makeDirectory(ghDir, { recursive: true }).pipe(Effect.ignore);
    yield* fs.chmod(cliDir, 0o700).pipe(Effect.ignore);
    yield* fs.chmod(ghDir, 0o700).pipe(Effect.ignore);
    const lines = [
      "github.com:",
      `  user: ${next.login}`,
      `  oauth_token: ${next.token}`,
      "  git_protocol: https",
    ];
    if (next.accounts.length > 1) {
      lines.push("  users:");
      for (const account of next.accounts) {
        lines.push(`    ${account.login}:`);
        lines.push(`      oauth_token: ${account.token}`);
      }
    }
    lines.push("");
    const hostsYaml = lines.join("\n");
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
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, encodeJsonUnknown({ version: 1, record: encrypted }));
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

  const snapshot = (): OpenBotGitHubSnapshot => {
    const accounts = storedAccounts();
    const primary = defaultAccount();
    const publicAccounts: OpenBotGitHubAccount[] = accounts.map((account) => ({
      login: account.login,
      avatarUrl: account.avatarUrl,
      state: account.state,
      isDefault: primary !== null && account.login.toLowerCase() === primary.login.toLowerCase(),
      repositories: account.repositories.map((repo) => ({
        fullName: repo.fullName,
        private: repo.private,
      })),
    }));
    const anyConnected = accounts.some((a) => a.state === "connected");
    const state = pendingDevice
      ? "pending"
      : anyConnected
        ? "connected"
        : accounts.length > 0 || expiredState
          ? "expired"
          : "disconnected";

    return {
      connected: accounts.length > 0 && anyConnected,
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
    };
  };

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
    const account = accountForRepo(repo);
    if (!account || !SAFE_REPO_RE.test(repo)) {
      return { labels: [] as string[], assignees: [] as string[] };
    }
    const [owner, name] = repo.split("/");
    if (!owner || !name) {
      return { labels: [] as string[], assignees: [] as string[] };
    }
    const headers = githubHeaders(account.token);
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
    readonly login?: string | undefined;
    readonly repo?: string | undefined;
  }) {
    const inferredRepo = input.repo ?? extractRepoFromApiPath(input.apiPath);
    const account = accountForRepo(inferredRepo, input.login);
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

  const workflowApi: WorkflowGitHubApi = createGitHubRest({
    fetch: httpFetch,
    tokens: (repository) => {
      const account = accountForRepo(repository);
      return Effect.succeed(account ? { user: account.token, bot: account.token } : null);
    },
    download: (url, maxBytes) =>
      Effect.promise(
        async () => (await downloadMirrorAttachment(url, maxBytes)) ?? new Uint8Array(),
      ),
  });

  const upsertAccount = Effect.fn("OpenBot.githubUpsertAccount")(function* (
    nextAccount: StoredGitHubAccount,
    opts?: {
      readonly webhookSecret?: string | null | undefined;
      readonly makeDefault?: boolean | undefined;
    },
  ) {
    const existing = storedAccounts();
    const index = existing.findIndex(
      (a) => a.login.toLowerCase() === nextAccount.login.toLowerCase(),
    );
    if (index < 0 && existing.length >= OPENBOT_MAX_GITHUB_ACCOUNTS) {
      return yield* refused(
        `You can connect at most ${OPENBOT_MAX_GITHUB_ACCOUNTS} GitHub accounts.`,
      );
    }
    const updatedAccounts =
      index >= 0
        ? existing.map((a, i) => (i === index ? nextAccount : a))
        : [...existing, nextAccount];
    const defaultLogin =
      opts?.makeDefault || !record?.defaultLogin ? nextAccount.login : record.defaultLogin;
    const webhookSecret =
      opts?.webhookSecret !== undefined ? opts.webhookSecret : (record?.webhookSecret ?? null);
    yield* persist({
      token: nextAccount.token,
      login: nextAccount.login,
      avatarUrl: nextAccount.avatarUrl,
      repositories: mergeRepositories(updatedAccounts),
      webhookSecret,
      defaultLogin,
      accounts: updatedAccounts,
      ...(record?.agentRepos ? { agentRepos: record.agentRepos } : {}),
    }).pipe(Effect.mapError(() => refused("Could not save GitHub connection.")));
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
          case "connect":
          case "addAccount": {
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
              input.webhookSecret !== undefined ? input.webhookSecret.trim() || null : undefined;
            const makeDefault =
              input.makeDefault !== undefined
                ? input.makeDefault
                : input._tag === "connect" || storedAccounts().length === 0;
            yield* upsertAccount(
              {
                token,
                login: account.login,
                avatarUrl: account.avatarUrl,
                state: "connected",
                repositories: account.repositories,
              },
              { webhookSecret, makeDefault },
            );
            changed();
            return snapshot();
          }
          case "setDefaultAccount": {
            if (!record) return yield* refused("Connect GitHub first.");
            const found = storedAccounts().find(
              (a) => a.login.toLowerCase() === input.login.trim().toLowerCase(),
            );
            if (!found) return yield* notFound(`GitHub account "${input.login}" is not connected.`);
            yield* persist({ ...record, defaultLogin: found.login }).pipe(
              Effect.mapError(() => refused("Could not update default GitHub account.")),
            );
            changed();
            return snapshot();
          }
          case "removeAccount": {
            if (!record) return snapshot();
            const target = input.login.trim().toLowerCase();
            const remaining = storedAccounts().filter((a) => a.login.toLowerCase() !== target);
            if (remaining.length === storedAccounts().length) {
              return yield* notFound(`GitHub account "${input.login}" is not connected.`);
            }
            if (remaining.length === 0) {
              yield* cancelPendingDeviceFlow();
              lastError = null;
              expiredState = false;
              yield* persist(null).pipe(Effect.ignore);
              invokeDisconnectListeners(disconnectListeners);
              changed();
              return snapshot();
            }
            const nextDefault =
              record.defaultLogin?.toLowerCase() === target
                ? remaining[0]!.login
                : record.defaultLogin;
            yield* persist({
              ...record,
              defaultLogin: nextDefault,
              accounts: remaining,
            }).pipe(Effect.mapError(() => refused("Could not remove GitHub account.")));
            changed();
            return snapshot();
          }
          case "startDeviceFlow": {
            yield* cancelPendingDeviceFlow();
            const clientId = resolveGitHubDeviceClientId(input.clientId);
            if (!clientId) {
              return yield* refused("Invalid GitHub OAuth client ID.");
            }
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
                    yield* upsertAccount(
                      {
                        token: tokenSet.accessToken,
                        refreshToken: tokenSet.refreshToken,
                        expiresAt:
                          tokenSet.accessTokenExpiresAt !== null
                            ? DateTime.formatIso(DateTime.makeUnsafe(tokenSet.accessTokenExpiresAt))
                            : null,
                        clientId,
                        login: account.login,
                        avatarUrl: account.avatarUrl,
                        state: "connected",
                        repositories: account.repositories,
                      },
                      { makeDefault: storedAccounts().length === 0 },
                    ).pipe(Effect.ignore);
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
            const targetLogin = input.login?.trim().toLowerCase();
            const currentAccounts = storedAccounts();
            const updatedAccounts: StoredGitHubAccount[] = [];
            let firstError: OpenBotChannelError | null = null;

            for (const entry of currentAccounts) {
              if (targetLogin && entry.login.toLowerCase() !== targetLogin) {
                updatedAccounts.push(entry);
                continue;
              }
              let activeToken = entry.token;
              let nextRefresh = entry.refreshToken;
              let nextExpiresAt = entry.expiresAt;
              if (entry.refreshToken && entry.clientId) {
                const refreshed = yield* refreshGitHubToken({
                  clientId: entry.clientId,
                  refreshToken: entry.refreshToken,
                  fetch: httpFetch,
                }).pipe(Effect.orElseSucceed(() => null));
                if (refreshed) {
                  activeToken = refreshed.accessToken;
                  nextRefresh = refreshed.refreshToken ?? entry.refreshToken;
                  nextExpiresAt =
                    refreshed.accessTokenExpiresAt !== null
                      ? DateTime.formatIso(DateTime.makeUnsafe(refreshed.accessTokenExpiresAt))
                      : entry.expiresAt;
                }
              }
              const fetched = yield* fetchAccount(activeToken).pipe(
                Effect.map((acc) => ({ ok: true as const, acc })),
                Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
              );
              if (!fetched.ok) {
                firstError ??= fetched.error;
                updatedAccounts.push({ ...entry, state: "expired" });
              } else {
                updatedAccounts.push({
                  ...entry,
                  token: activeToken,
                  ...(nextRefresh ? { refreshToken: nextRefresh } : {}),
                  ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
                  login: fetched.acc.login,
                  avatarUrl: fetched.acc.avatarUrl,
                  state: "connected",
                  repositories: fetched.acc.repositories,
                });
              }
            }

            if (firstError && updatedAccounts.every((a) => a.state === "expired")) {
              lastError = redactSecrets(firstError.message);
              yield* persist({ ...record, accounts: updatedAccounts }).pipe(Effect.ignore);
              changed();
              return yield* firstError;
            }
            lastError = firstError ? redactSecrets(firstError.message) : null;
            expiredState = false;
            yield* persist({ ...record, accounts: updatedAccounts }).pipe(
              Effect.mapError(() => refused("Could not update GitHub connection.")),
            );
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
    login: () => defaultAccount()?.login ?? null,
    token: (login?: string) => accountForRepo(undefined, login)?.token ?? null,
    tokenForRepo: (repoFullName: string) => accountForRepo(repoFullName)?.token ?? null,
    accounts: () =>
      storedAccounts().map((a) => ({
        login: a.login,
        avatarUrl: a.avatarUrl,
        state: a.state,
        repositories: a.repositories,
      })),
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
