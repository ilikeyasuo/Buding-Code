import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotChannelError,
  type OpenBotClientBrowserAction,
  type OpenBotClientBrowserCommand,
  type OpenBotClientBrowserFailureCode,
  type OpenBotClientBrowserPendingCommand,
  type OpenBotClientBrowserResult,
  type OpenBotClientBrowserResultData,
  type OpenBotClientBrowserSession,
  type OpenBotClientBrowserSnapshot,
  type OpenBotClientBrowserTab,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const DEFAULT_PRESENCE_TTL_MS = 90_000;
const DEFAULT_RECONNECT_WAIT_MS = 10_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
const MAX_LONG_POLL_WAIT_MS = 25_000;
const EXTENSION_TOKEN_PREFIX = "obcb_";
const TOKENS_FILE_NAME = "openbot-client-browser-tokens.json";

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const OPENBOT_CLIENT_BROWSER_PATH_PREFIX = "/api/openbot/client-browser";
export const OPENBOT_CLIENT_BROWSER_REGISTER_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/register`;
export const OPENBOT_CLIENT_BROWSER_POLL_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/poll`;
export const OPENBOT_CLIENT_BROWSER_RESULT_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/result`;
export const OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/disconnect`;
export const OPENBOT_CLIENT_BROWSER_TOKEN_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/token`;

export interface BotClientBrowserTiming {
  readonly presenceMs?: number;
  readonly reconnectMs?: number;
  readonly commandMs?: number;
  readonly stateDir?: string;
}

export interface BotClientBrowserTokenRecord {
  readonly tokenId: string;
  readonly label: string;
  readonly memberId: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export interface IssuedBotClientBrowserToken extends BotClientBrowserTokenRecord {
  readonly token: string;
}

interface StoredExtensionToken {
  readonly tokenId: string;
  readonly hashBytes: Uint8Array;
  readonly label: string;
  readonly memberId: string;
  readonly createdAt: string;
  lastUsedAt: string | null;
}

interface SessionPresence {
  readonly sessionId: string;
  readonly chromeKey: string;
  readonly memberId: string;
  tabs: OpenBotClientBrowserTab[];
  status: "connected" | "reconnecting";
  order: number;
  connectedAt: string;
  lastSeenAt: string;
  expiresAtMs: number;
  reconnectExpiresAtMs: number | null;
}

interface PendingBrowserCommand {
  readonly item: OpenBotClientBrowserPendingCommand;
  readonly deferred: Deferred.Deferred<
    | { readonly ok: true; readonly result: OpenBotClientBrowserResultData }
    | { readonly ok: false; readonly code: OpenBotClientBrowserFailureCode; readonly error: string }
  >;
}

const sha256Bytes = (value: string): Effect.Effect<Uint8Array> =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return new Uint8Array(digest);
  });

const sha256HexPrefix = (value: string, length: number): Effect.Effect<string> =>
  sha256Bytes(value).pipe(Effect.map((bytes) => Hex.encode(bytes).slice(0, length)));

const timingSafeEqualBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
};

const stableShortKey = (value: string, length: number): string => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, length);
};

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

export const makeBotClientBrowser = Effect.fn("OpenBot.clientBrowser")(function* (
  changed: () => void,
  timing: BotClientBrowserTiming = {},
) {
  const random = yield* SecureRandom.SecureRandom;
  const clock = yield* Clock.Clock;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const presenceMs = timing.presenceMs ?? DEFAULT_PRESENCE_TTL_MS;
  const reconnectMs = timing.reconnectMs ?? DEFAULT_RECONNECT_WAIT_MS;
  const commandMs = timing.commandMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const tokenPersistLock = Semaphore.makeUnsafe(1);
  const tokensFilePath =
    timing.stateDir && Option.isSome(fsOpt) && Option.isSome(pathOpt)
      ? pathOpt.value.join(timing.stateDir, TOKENS_FILE_NAME)
      : null;

  const sessions = new Map<string, SessionPresence>();
  const pending = new Map<string, PendingBrowserCommand>();
  const pollWaiters = new Map<string, Set<Deferred.Deferred<void>>>();
  const tokens = new Map<string, StoredExtensionToken>();
  let orderSeq = 0;

  if (tokensFilePath !== null && Option.isSome(fsOpt)) {
    const fs = fsOpt.value;
    const exists = yield* fs.exists(tokensFilePath).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      const raw = yield* fs.readFileString(tokensFilePath).pipe(Effect.orElseSucceed(() => ""));
      if (raw.trim().length > 0) {
        const parsed = yield* Effect.try({
          try: () => decodeUnknownJson(raw),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          Array.isArray((parsed as { tokens?: unknown }).tokens)
        ) {
          for (const item of (parsed as { tokens: unknown[] }).tokens) {
            if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
            const rec = item as Record<string, unknown>;
            if (
              typeof rec.tokenId !== "string" ||
              !rec.tokenId ||
              typeof rec.hashHex !== "string" ||
              !/^[0-9a-f]{64}$/iu.test(rec.hashHex) ||
              typeof rec.memberId !== "string" ||
              !rec.memberId ||
              typeof rec.createdAt !== "string"
            ) {
              continue;
            }
            const decodedBytes = Hex.decode(rec.hashHex);
            if (decodedBytes._tag !== "Success" || decodedBytes.success.byteLength !== 32) {
              continue;
            }
            tokens.set(rec.tokenId, {
              tokenId: rec.tokenId,
              hashBytes: decodedBytes.success,
              label: typeof rec.label === "string" ? rec.label : "",
              memberId: rec.memberId,
              createdAt: rec.createdAt,
              lastUsedAt: typeof rec.lastUsedAt === "string" ? rec.lastUsedAt : null,
            });
          }
        }
      }
    }
  }

  const persistTokens = Effect.fn("BotClientBrowser.persistTokens")(function* () {
    if (tokensFilePath === null || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
      return;
    }
    const fs = fsOpt.value;
    const path = pathOpt.value;
    yield* tokenPersistLock
      .withPermit(
        Effect.gen(function* () {
          yield* fs.makeDirectory(path.dirname(tokensFilePath), { recursive: true });
          const payload = {
            version: 1,
            tokens: [...tokens.values()].map((entry) => ({
              tokenId: entry.tokenId,
              hashHex: Hex.encode(entry.hashBytes),
              label: entry.label,
              memberId: entry.memberId,
              createdAt: entry.createdAt,
              lastUsedAt: entry.lastUsedAt,
            })),
          };
          yield* writeFileStringAtomically({
            filePath: tokensFilePath,
            contents: encodeUnknownJson(payload),
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          );
        }),
      )
      .pipe(Effect.ignore);
  });

  const wakePollWaiters = (sessionId: string) => {
    const waiters = pollWaiters.get(sessionId);
    if (!waiters) return;
    pollWaiters.delete(sessionId);
    for (const waiter of waiters) {
      Deferred.doneUnsafe(waiter, Effect.void);
    }
  };

  const failPendingForSession = (
    sessionId: string,
    code: OpenBotClientBrowserFailureCode,
    error: string,
  ) => {
    for (const [id, entry] of pending) {
      if (entry.item.sessionId !== sessionId) continue;
      pending.delete(id);
      Deferred.doneUnsafe(entry.deferred, Effect.succeed({ ok: false, code, error }));
    }
    wakePollWaiters(sessionId);
  };

  const pruneExpired = (nowMs: number) => {
    let removed = false;
    for (const [sessionId, session] of sessions) {
      const expired =
        session.expiresAtMs <= nowMs ||
        (session.reconnectExpiresAtMs !== null && session.reconnectExpiresAtMs <= nowMs);
      if (expired) {
        sessions.delete(sessionId);
        failPendingForSession(sessionId, "not-shared", "Browser session ended.");
        removed = true;
      }
    }
    if (removed) changed();
  };

  const toPublicSession = (session: SessionPresence): OpenBotClientBrowserSession => ({
    sessionId: session.sessionId,
    chromeKey: session.chromeKey,
    memberId: session.memberId,
    tabs: session.tabs.map((tab) => ({ ...tab })),
    status: session.status,
    connectedAt: session.connectedAt,
    lastSeenAt: session.lastSeenAt,
  });

  const snapshot = (memberId?: string): OpenBotClientBrowserSnapshot => {
    pruneExpired(clock.currentTimeMillisUnsafe());
    const list = [...sessions.values()]
      .filter((s) => !memberId || s.memberId === memberId)
      .sort((a, b) => b.order - a.order)
      .map(toPublicSession);
    return {
      sessions: list,
      pendingCount: pending.size,
    };
  };

  const sharedTabs = (memberId = OPENBOT_LOCAL_MEMBER_ID) => {
    pruneExpired(clock.currentTimeMillisUnsafe());
    const memberHash = stableShortKey(memberId, 8);
    return [...sessions.values()]
      .filter((s) => s.memberId === memberId)
      .sort((a, b) => b.order - a.order)
      .flatMap((s) =>
        s.tabs.map((tab) => ({
          ...tab,
          id: `chrome:${memberHash}:${s.chromeKey}:${tab.id}`,
          rawTabId: tab.id,
          chromeKey: s.chromeKey,
          sessionId: s.sessionId,
        })),
      );
  };

  const resolveTabTarget = (
    tabId: string,
    memberId = OPENBOT_LOCAL_MEMBER_ID,
  ): { readonly session: SessionPresence; readonly rawTabId: string } | null => {
    pruneExpired(clock.currentTimeMillisUnsafe());
    if (tabId.startsWith("chrome:")) {
      const parts = tabId.slice("chrome:".length).split(":");
      const chromeKey = parts[1] ?? "";
      const rawTabId = parts.slice(2).join(":");
      const session = [...sessions.values()].find(
        (s) => s.chromeKey === chromeKey && (!memberId || s.memberId === memberId),
      );
      return session && rawTabId ? { session, rawTabId } : null;
    }
    const matching = [...sessions.values()]
      .filter((s) => !memberId || s.memberId === memberId)
      .sort((a, b) => b.order - a.order)
      .find((s) => s.tabs.some((tab) => tab.id === tabId));
    return matching ? { session: matching, rawTabId: tabId } : null;
  };

  const requestCommand = Effect.fn("BotClientBrowser.requestCommand")(function* (input: {
    readonly memberId?: string;
    readonly sessionId?: string;
    readonly chromeKey?: string;
    readonly agentId: string;
    readonly agentName: string;
    readonly command: OpenBotClientBrowserCommand;
  }): Effect.fn.Return<OpenBotClientBrowserResultData, OpenBotChannelError> {
    const nowMs = yield* Clock.currentTimeMillis;
    pruneExpired(nowMs);
    const memberId = input.memberId ?? OPENBOT_LOCAL_MEMBER_ID;
    const memberSessions = [...sessions.values()]
      .filter((s) => s.memberId === memberId)
      .sort((a, b) => b.order - a.order);
    const session = input.sessionId
      ? memberSessions.find((s) => s.sessionId === input.sessionId)
      : input.chromeKey
        ? memberSessions.find((s) => s.chromeKey === input.chromeKey)
        : memberSessions[0];
    if (!session) {
      return yield* notFound("No shared Chrome browser session is connected.");
    }

    const requestId = yield* random.uuidV4();
    const deferred = yield* Deferred.make<
      | { readonly ok: true; readonly result: OpenBotClientBrowserResultData }
      | {
          readonly ok: false;
          readonly code: OpenBotClientBrowserFailureCode;
          readonly error: string;
        }
    >();
    const item: OpenBotClientBrowserPendingCommand = {
      requestId,
      sessionId: session.sessionId,
      chromeKey: session.chromeKey,
      memberId: session.memberId,
      agentId: input.agentId,
      agentName: input.agentName.slice(0, 64),
      command: input.command,
      createdAt: isoFromMs(nowMs),
    };
    pending.set(requestId, { item, deferred });
    wakePollWaiters(session.sessionId);
    changed();

    const outcome = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(commandMs)),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.delete(requestId)) changed();
        }),
      ),
    );
    if (Option.isNone(outcome)) {
      return yield* failed("The Chrome browser extension did not answer in time.");
    }
    if (!outcome.value.ok) {
      if (outcome.value.code === "denied") {
        return yield* refused(outcome.value.error || "The person denied this action in Chrome.");
      }
      if (outcome.value.code === "not-found" || outcome.value.code === "not-shared") {
        return yield* notFound(outcome.value.error || "The Chrome tab is no longer shared.");
      }
      return yield* failed(outcome.value.error || "Chrome could not complete the action.");
    }
    return outcome.value.result;
  });

  const action = Effect.fn("BotClientBrowser.action")(function* (
    input: OpenBotClientBrowserAction,
  ): Effect.fn.Return<OpenBotClientBrowserResult, OpenBotChannelError> {
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = isoFromMs(nowMs);
    pruneExpired(nowMs);

    switch (input._tag) {
      case "list":
        return { _tag: "snapshot" as const, snapshot: snapshot(input.memberId) };

      case "setPresence": {
        const memberId = input.memberId ?? OPENBOT_LOCAL_MEMBER_ID;
        const existing = sessions.get(input.sessionId);
        if (!input.sharing || (existing && existing.memberId !== memberId)) {
          sessions.delete(input.sessionId);
          failPendingForSession(input.sessionId, "not-shared", "Browser sharing stopped.");
        }
        if (input.sharing) {
          const kept = sessions.get(input.sessionId);
          const chromeKey = kept?.chromeKey ?? (yield* sha256HexPrefix(input.sessionId, 6));
          sessions.set(input.sessionId, {
            sessionId: input.sessionId,
            chromeKey,
            memberId,
            tabs: input.tabs.map((t) => ({ ...t })),
            status: "connected",
            order: kept?.order ?? ++orderSeq,
            connectedAt: kept?.connectedAt ?? nowIso,
            lastSeenAt: nowIso,
            expiresAtMs: nowMs + presenceMs,
            reconnectExpiresAtMs: null,
          });
        }
        changed();
        return { _tag: "snapshot" as const, snapshot: snapshot(input.memberId) };
      }

      case "connectionLost": {
        const existing = sessions.get(input.sessionId);
        if (existing) {
          existing.status = "reconnecting";
          existing.reconnectExpiresAtMs = nowMs + reconnectMs;
          changed();
        }
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }

      case "connectionBack": {
        const existing = sessions.get(input.sessionId);
        const memberId = input.memberId ?? existing?.memberId;
        if (existing && (!memberId || existing.memberId === memberId)) {
          existing.status = "connected";
          existing.lastSeenAt = nowIso;
          existing.expiresAtMs = nowMs + presenceMs;
          existing.reconnectExpiresAtMs = null;
          changed();
        }
        return { _tag: "snapshot" as const, snapshot: snapshot(input.memberId) };
      }

      case "disconnectSession": {
        sessions.delete(input.sessionId);
        failPendingForSession(input.sessionId, "not-shared", "Browser session disconnected.");
        changed();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }

      case "pollPendingCommands": {
        const commands = [...pending.values()]
          .filter(
            (entry) =>
              entry.item.sessionId === input.sessionId &&
              (!input.memberId || entry.item.memberId === input.memberId),
          )
          .map((entry) => entry.item);
        return {
          _tag: "pendingCommands" as const,
          commands,
          snapshot: snapshot(input.memberId),
        };
      }

      case "submitCommandResult": {
        const entry = pending.get(input.requestId);
        if (
          !entry ||
          entry.item.sessionId !== input.sessionId ||
          (input.memberId && entry.item.memberId !== input.memberId)
        ) {
          return {
            _tag: "commandResultAccepted" as const,
            accepted: false,
            snapshot: snapshot(input.memberId),
          };
        }
        pending.delete(input.requestId);
        yield* Deferred.succeed(
          entry.deferred,
          input.ok
            ? { ok: true as const, result: input.result ?? {} }
            : {
                ok: false as const,
                code: input.code ?? "failed",
                error: input.error ?? "Browser command failed.",
              },
        );
        changed();
        return {
          _tag: "commandResultAccepted" as const,
          accepted: true,
          snapshot: snapshot(input.memberId),
        };
      }

      case "requestCommand": {
        const result = yield* requestCommand({
          ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
          ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
          ...(input.chromeKey !== undefined ? { chromeKey: input.chromeKey } : {}),
          agentId: input.agentId,
          agentName: input.agentName,
          command: input.command,
        });
        return {
          _tag: "commandResult" as const,
          result,
          snapshot: snapshot(input.memberId),
        };
      }

      case "issueToken": {
        const issued = yield* issueConnectionToken({
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
        });
        return {
          _tag: "issuedToken" as const,
          token: issued,
          tokens: listConnectionTokens(input.memberId),
          snapshot: snapshot(input.memberId),
        };
      }

      case "listTokens": {
        return {
          _tag: "tokens" as const,
          tokens: listConnectionTokens(input.memberId),
          snapshot: snapshot(input.memberId),
        };
      }

      case "revokeToken": {
        const existing = tokens.get(input.tokenId);
        if (existing && input.memberId && existing.memberId !== input.memberId) {
          return yield* refused("You can only revoke your own shared browser tokens.");
        }
        const revoked = tokens.delete(input.tokenId);
        if (revoked) {
          yield* persistTokens();
          changed();
        }
        return {
          _tag: "tokenRevoked" as const,
          revoked,
          tokens: listConnectionTokens(input.memberId),
          snapshot: snapshot(input.memberId),
        };
      }
    }
  });

  const issueConnectionToken = Effect.fn("BotClientBrowser.issueConnectionToken")(function* (
    input: { readonly label?: string; readonly memberId?: string } = {},
  ): Effect.fn.Return<IssuedBotClientBrowserToken> {
    const nowMs = yield* Clock.currentTimeMillis;
    const tokenId = yield* random.uuidV4();
    const secretBytes = yield* Effect.sync(() => {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      return bytes;
    });
    const token = `${EXTENSION_TOKEN_PREFIX}${Hex.encode(secretBytes)}`;
    const hashBytes = yield* sha256Bytes(token);
    const label = input.label?.trim() ?? "";
    const memberId = input.memberId ?? OPENBOT_LOCAL_MEMBER_ID;
    const createdAt = isoFromMs(nowMs);
    tokens.set(tokenId, {
      tokenId,
      hashBytes,
      label,
      memberId,
      createdAt,
      lastUsedAt: null,
    });
    yield* persistTokens();
    changed();
    return {
      tokenId,
      token,
      label,
      memberId,
      createdAt,
      lastUsedAt: null,
    };
  });

  const verifyConnectionToken = Effect.fn("BotClientBrowser.verifyConnectionToken")(function* (
    rawToken: string,
  ): Effect.fn.Return<{
    readonly tokenId: string;
    readonly memberId: string;
    readonly label: string;
  } | null> {
    const trimmed = rawToken.trim();
    if (!trimmed.startsWith(EXTENSION_TOKEN_PREFIX) || tokens.size === 0) {
      return null;
    }
    const candidateHash = yield* sha256Bytes(trimmed);
    let matched: StoredExtensionToken | null = null;
    for (const entry of tokens.values()) {
      if (timingSafeEqualBytes(candidateHash, entry.hashBytes)) {
        matched = entry;
      }
    }
    if (matched === null) return null;
    matched.lastUsedAt = isoFromMs(yield* Clock.currentTimeMillis);
    yield* persistTokens();
    return {
      tokenId: matched.tokenId,
      memberId: matched.memberId,
      label: matched.label,
    };
  });

  const revokeConnectionToken = (tokenId: string): boolean => {
    const deleted = tokens.delete(tokenId);
    if (deleted) {
      runFork(persistTokens());
      changed();
    }
    return deleted;
  };

  const listConnectionTokens = (memberId?: string): ReadonlyArray<BotClientBrowserTokenRecord> =>
    [...tokens.values()]
      .filter((entry) => !memberId || entry.memberId === memberId)
      .map((entry) => ({
        tokenId: entry.tokenId,
        label: entry.label,
        memberId: entry.memberId,
        createdAt: entry.createdAt,
        lastUsedAt: entry.lastUsedAt,
      }));

  const pendingCommandsFor = (
    sessionId: string,
    memberId?: string,
    excludeRequestIds?: ReadonlySet<string>,
  ): ReadonlyArray<OpenBotClientBrowserPendingCommand> =>
    [...pending.values()]
      .filter(
        (entry) =>
          entry.item.sessionId === sessionId &&
          (!memberId || entry.item.memberId === memberId) &&
          (!excludeRequestIds || !excludeRequestIds.has(entry.item.requestId)),
      )
      .map((entry) => entry.item);

  const waitForPendingCommands = Effect.fn("BotClientBrowser.waitForPendingCommands")(
    function* (input: {
      readonly sessionId: string;
      readonly memberId?: string;
      readonly waitMs?: number;
      readonly excludeRequestIds?: ReadonlyArray<string>;
    }): Effect.fn.Return<{
      readonly commands: ReadonlyArray<OpenBotClientBrowserPendingCommand>;
      readonly snapshot: OpenBotClientBrowserSnapshot;
    }> {
      const nowMs = yield* Clock.currentTimeMillis;
      pruneExpired(nowMs);
      const session = sessions.get(input.sessionId);
      if (session && (!input.memberId || session.memberId === input.memberId)) {
        session.status = "connected";
        session.lastSeenAt = isoFromMs(nowMs);
        session.expiresAtMs = nowMs + presenceMs;
        session.reconnectExpiresAtMs = null;
      }
      const exclude =
        input.excludeRequestIds && input.excludeRequestIds.length > 0
          ? new Set(input.excludeRequestIds)
          : undefined;
      const immediate = pendingCommandsFor(input.sessionId, input.memberId, exclude);
      const boundedWaitMs =
        input.waitMs !== undefined && Number.isFinite(input.waitMs)
          ? Math.max(0, Math.min(Math.round(input.waitMs), MAX_LONG_POLL_WAIT_MS))
          : 0;
      if (
        immediate.length > 0 ||
        boundedWaitMs <= 0 ||
        !session ||
        (input.memberId && session.memberId !== input.memberId)
      ) {
        return {
          commands: immediate,
          snapshot: snapshot(input.memberId),
        };
      }

      const waiter = yield* Deferred.make<void>();
      const waiters = pollWaiters.get(input.sessionId) ?? new Set<Deferred.Deferred<void>>();
      waiters.add(waiter);
      pollWaiters.set(input.sessionId, waiters);

      yield* Deferred.await(waiter).pipe(
        Effect.timeoutOption(Duration.millis(boundedWaitMs)),
        Effect.ensuring(
          Effect.sync(() => {
            const current = pollWaiters.get(input.sessionId);
            if (!current) return;
            current.delete(waiter);
            if (current.size === 0) pollWaiters.delete(input.sessionId);
          }),
        ),
      );

      const afterMs = yield* Clock.currentTimeMillis;
      pruneExpired(afterMs);
      const activeAfter = sessions.get(input.sessionId);
      if (activeAfter && (!input.memberId || activeAfter.memberId === input.memberId)) {
        activeAfter.lastSeenAt = isoFromMs(afterMs);
        activeAfter.expiresAtMs = afterMs + presenceMs;
      }
      return {
        commands: pendingCommandsFor(input.sessionId, input.memberId, exclude),
        snapshot: snapshot(input.memberId),
      };
    },
  );

  const disconnectOwnedSession = Effect.fn("BotClientBrowser.disconnectOwnedSession")(function* (
    sessionId: string,
    memberId?: string,
  ): Effect.fn.Return<OpenBotClientBrowserSnapshot, OpenBotChannelError> {
    pruneExpired(yield* Clock.currentTimeMillis);
    const existing = sessions.get(sessionId);
    if (existing && memberId && existing.memberId !== memberId) {
      return yield* refused("Session belongs to another member.");
    }
    sessions.delete(sessionId);
    failPendingForSession(sessionId, "not-shared", "Browser session disconnected.");
    changed();
    return snapshot(memberId);
  });

  const close = () =>
    Effect.sync(() => {
      for (const sessionId of sessions.keys()) {
        failPendingForSession(sessionId, "not-shared", "Server shutting down.");
      }
      for (const sessionId of pollWaiters.keys()) {
        wakePollWaiters(sessionId);
      }
      sessions.clear();
      pending.clear();
      pollWaiters.clear();
      tokens.clear();
    });

  return {
    snapshot,
    sharedTabs,
    resolveTabTarget,
    requestCommand,
    action,
    issueConnectionToken,
    verifyConnectionToken,
    revokeConnectionToken,
    listConnectionTokens,
    waitForPendingCommands,
    disconnectOwnedSession,
    close,
  };
});

export type BotClientBrowser = Effect.Success<ReturnType<typeof makeBotClientBrowser>>;
