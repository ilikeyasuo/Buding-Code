// @effect-diagnostics nodeBuiltinImport:off -- HMAC signature verification requires node:crypto timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import {
  OpenBotChannelError,
  type OpenBotGitHubAction,
  type OpenBotGitHubRepository,
  type OpenBotGitHubSnapshot,
} from "@t3tools/contracts";
import { createGitHubRest, type WorkflowGitHubApi } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

export const OPENBOT_GITHUB_WEBHOOK_PATH = "/api/openbot/github/webhook";

interface StoredGitHubRecord {
  readonly token: string;
  readonly webhookSecret: string | null;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly repositories: ReadonlyArray<OpenBotGitHubRepository>;
}

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const githubHeaders = (token: string) => ({
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "User-Agent": "T3Code-OpenBot",
  "X-GitHub-Api-Version": "2022-11-28",
});

export const verifyGitHubWebhookSignature = (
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

export const makeBotGitHub = Effect.fn("OpenBot.github")(function* (
  stateDir: string,
  changed: () => void,
  httpFetch: typeof fetch = fetch,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-github-key", 32);
  const cipher = routineCipher(key);
  const filePath = path.join(stateDir, "openbot-github.json");
  const lock = Semaphore.makeUnsafe(1);

  let record: StoredGitHubRecord | null = null;
  let lastError: string | null = null;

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
            webhookSecret: typeof parsed.webhookSecret === "string" ? parsed.webhookSecret : null,
            login: parsed.login,
            avatarUrl: typeof parsed.avatarUrl === "string" ? parsed.avatarUrl : null,
            repositories: Array.isArray(parsed.repositories)
              ? parsed.repositories.filter(
                  (repo): repo is OpenBotGitHubRepository =>
                    repo != null &&
                    typeof repo.fullName === "string" &&
                    typeof repo.private === "boolean",
                )
              : [],
          };
        },
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
    }
  }

  const persist = Effect.fn("OpenBot.githubPersist")(function* (next: StoredGitHubRecord | null) {
    if (next === null) {
      if (yield* fs.exists(filePath)) {
        yield* fs.remove(filePath).pipe(Effect.ignore);
      }
      record = null;
      return;
    }
    const encrypted = cipher.encrypt(encodeJsonUnknown(next)).toString("base64");
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, encodeJsonUnknown({ version: 1, record: encrypted }));
    record = next;
  });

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
    const reposResponse = yield* Effect.tryPromise({
      try: () =>
        httpFetch("https://api.github.com/user/repos?per_page=100&sort=updated", {
          headers: githubHeaders(token),
        }),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    let repositories: OpenBotGitHubRepository[] = [];
    if (reposResponse?.ok) {
      const parsed = (yield* Effect.tryPromise({
        try: () => reposResponse.json(),
        catch: () => [],
      }).pipe(Effect.orElseSucceed(() => []))) as Array<{
        full_name?: unknown;
        private?: unknown;
      }>;
      if (Array.isArray(parsed)) {
        repositories = parsed
          .filter((item) => typeof item.full_name === "string")
          .map((item) => ({
            fullName: String(item.full_name),
            private: item.private === true,
          }));
      }
    }
    return {
      login: user.login,
      avatarUrl: typeof user.avatar_url === "string" ? user.avatar_url : null,
      repositories,
    };
  });

  const snapshot = (): OpenBotGitHubSnapshot => ({
    connected: record !== null,
    login: record?.login ?? null,
    avatarUrl: record?.avatarUrl ?? null,
    webhookSecretSet: Boolean(record?.webhookSecret),
    webhookPath: OPENBOT_GITHUB_WEBHOOK_PATH,
    repositories: record?.repositories ?? [],
    error: lastError,
  });

  const workflowApi: WorkflowGitHubApi = createGitHubRest({
    fetch: httpFetch,
    tokens: () => Effect.succeed(record ? { user: record.token, bot: record.token } : null),
  });

  const action = Effect.fn("OpenBot.githubAction")(function* (
    input: OpenBotGitHubAction,
  ): Effect.fn.Return<OpenBotGitHubSnapshot, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "connect": {
            const token = input.token.trim();
            if (!token) return yield* refused("GitHub token is required.");
            const account = yield* fetchAccount(token).pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  lastError = error.message;
                  changed();
                }),
              ),
            );
            lastError = null;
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
            }).pipe(Effect.mapError(() => refused("Could not save GitHub connection.")));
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
            const account = yield* fetchAccount(record.token).pipe(
              Effect.tapError((error) =>
                Effect.sync(() => {
                  lastError = error.message;
                  changed();
                }),
              ),
            );
            lastError = null;
            yield* persist({
              ...record,
              login: account.login,
              avatarUrl: account.avatarUrl,
              repositories: account.repositories,
            }).pipe(Effect.mapError(() => refused("Could not update GitHub connection.")));
            changed();
            return snapshot();
          }
          case "disconnect": {
            lastError = null;
            yield* persist(null).pipe(Effect.ignore);
            changed();
            return snapshot();
          }
        }
      }),
    );
  });

  return {
    snapshot,
    action,
    workflowApi,
    login: () => record?.login ?? null,
    verifyWebhook: (body: Uint8Array, signatureHeader: string | undefined) => {
      if (!record?.webhookSecret) return false;
      return verifyGitHubWebhookSignature(record.webhookSecret, body, signatureHeader);
    },
  };
});
