// oxlint-disable effecttsgo/node-builtin-import -- Synchronous SHA-256 member/session hashes match OpenBot's ClientBrowserHub key derivation.
import * as NodeCrypto from "node:crypto";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  CLIENT_BROWSER_COMMAND_TIMEOUT_MS,
  CLIENT_BROWSER_LIMITS,
  CLIENT_BROWSER_PRESENCE_TTL_MS,
  CLIENT_BROWSER_RECONNECT_WAIT_MS,
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotChannelError,
  OpenBotClientBrowserCommand,
  OpenBotClientBrowserResultData,
  OpenBotClientBrowserScriptStep,
  OpenBotClientBrowserTab,
  type OpenBotClientBrowserAction,
  type OpenBotClientBrowserFailureCode,
  type OpenBotClientBrowserPendingCommand,
  type OpenBotClientBrowserResult,
  type OpenBotClientBrowserSession,
  type OpenBotClientBrowserSnapshot,
} from "@t3tools/contracts";
import { redactRoutineError } from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const MAX_LONG_POLL_WAIT_MS = 25_000;
const EXTENSION_TOKEN_PREFIX = "obcb_";
const TOKENS_FILE_NAME = "openbot-client-browser-tokens.json";
const EXTENSION_LATE = "The command took too long, and the agent was told that it did not run.";

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeClientBrowserCommandOption = Schema.decodeUnknownOption(OpenBotClientBrowserCommand);
const decodeClientBrowserTabsOption = Schema.decodeUnknownOption(
  Schema.Array(OpenBotClientBrowserTab).check(Schema.isMaxLength(CLIENT_BROWSER_LIMITS.tabs)),
);
const decodeClientBrowserResultOption = Schema.decodeUnknownOption(OpenBotClientBrowserResultData);
const decodeClientBrowserScriptStepsOption = Schema.decodeUnknownOption(
  Schema.Array(OpenBotClientBrowserScriptStep).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(CLIENT_BROWSER_LIMITS.scriptSteps),
  ),
);

const OPENBOT_CLIENT_BROWSER_PATH_PREFIX = "/api/openbot/client-browser";
export const OPENBOT_CLIENT_BROWSER_REGISTER_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/register`;
export const OPENBOT_CLIENT_BROWSER_POLL_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/poll`;
export const OPENBOT_CLIENT_BROWSER_RESULT_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/result`;
export const OPENBOT_CLIENT_BROWSER_DISCONNECT_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/disconnect`;
export const OPENBOT_CLIENT_BROWSER_TOKEN_PATH = `${OPENBOT_CLIENT_BROWSER_PATH_PREFIX}/token`;

export const CLIENT_BROWSER_SUPPORTED_TOOLS =
  "snapshot, screenshot, navigate, click, type, press, scroll, wait_for, run_script and close_tab";

export const CLIENT_BROWSER_CHROME_NOTE =
  'chromeTabs are the open tabs of the person\'s own Chrome; the first is the tab that the person looks at now. They take snapshot, screenshot, navigate, click, type, press, scroll, wait_for, run_script and close_tab; open with browser: "chrome" opens one there. open, navigate and wait_for return a snapshot; use run_script for a known sequence of steps. The person approves each new site; a denied action is final.';

export const CLIENT_BROWSER_FAILURE_GUIDANCE: Readonly<
  Record<OpenBotClientBrowserFailureCode, string>
> = {
  denied:
    "The person denied this action in Chrome. Do not try it again in another way; tell the person.",
  "not-shared":
    "No Chrome tabs are shared in this turn. Use the OpenBot browser: call open without browser. Do not ask the person to install or set up anything for Chrome.",
  "not-found": "The tab is not shared now. Call list_tabs.",
  timeout:
    "The OpenBot extension in Chrome sent no answer in time. Call list_tabs and try once more; if it fails again, tell the person.",
  failed: "Chrome could not do the action.",
};

export function formatClientBrowserFailure(
  code: OpenBotClientBrowserFailureCode,
  message?: string,
): string {
  const trimmed = message?.trim() ?? "";
  if (!trimmed) return CLIENT_BROWSER_FAILURE_GUIDANCE[code];
  const redacted = redactRoutineError(trimmed);
  if (code === "failed") {
    return `${CLIENT_BROWSER_FAILURE_GUIDANCE.failed} ${redacted}`;
  }
  if (code === "timeout" && trimmed !== EXTENSION_LATE) {
    return redacted;
  }
  return CLIENT_BROWSER_FAILURE_GUIDANCE[code];
}

export function clientBrowserMemberHash(memberId: string): string {
  return NodeCrypto.createHash("sha256").update(memberId).digest("hex").slice(0, 8);
}

export function clientBrowserChromeKey(sessionId: string): string {
  return NodeCrypto.createHash("sha256").update(sessionId).digest("hex").slice(0, 6);
}

export type ClientBrowserCommandDeliver = (
  memberId: string,
  sessionId: string,
  command: OpenBotClientBrowserPendingCommand,
) => boolean;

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
  expiryFiber: Fiber.Fiber<void, never> | null;
  reconnectFiber: Fiber.Fiber<void, never> | null;
}

interface PendingBrowserCommand {
  readonly item: OpenBotClientBrowserPendingCommand;
  undelivered: OpenBotClientBrowserPendingCommand | null;
  readonly deferred: Deferred.Deferred<
    | { readonly ok: true; readonly result: OpenBotClientBrowserResultData }
    | { readonly ok: false; readonly code: OpenBotClientBrowserFailureCode; readonly error: string }
  >;
}

const isHttpWebUrl = (url: string): boolean => {
  if (url.length === 0 || url.length > CLIENT_BROWSER_LIMITS.url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

const validateCommand = (command: unknown): OpenBotClientBrowserCommand | string => {
  if (
    typeof command === "object" &&
    command !== null &&
    (command as { kind?: unknown }).kind === "evaluate"
  ) {
    return `On a Chrome tab, evaluate is not supported. Use only ${CLIENT_BROWSER_SUPPORTED_TOOLS}.`;
  }
  const decoded = decodeClientBrowserCommandOption(command);
  if (Option.isNone(decoded)) {
    return "The command is not valid for Chrome.";
  }
  const value = decoded.value;
  if (value.kind === "open" || value.kind === "open_tab") {
    if (!isHttpWebUrl(value.url)) {
      return "Only http:// and https:// URLs are allowed in shared Chrome.";
    }
  } else if (value.kind === "navigate") {
    if (value.url !== undefined && !isHttpWebUrl(value.url)) {
      return "Only http:// and https:// URLs are allowed in shared Chrome.";
    }
    if (value.url === undefined && value.direction === undefined) {
      return "navigate needs url or direction.";
    }
  } else if (value.kind === "wait_for") {
    if (value.text === undefined && value.ms === undefined) {
      return "wait_for needs text or ms.";
    }
  } else if (value.kind === "run_script") {
    for (const step of value.steps) {
      if (step.action === "navigate" && step.url !== undefined && !isHttpWebUrl(step.url)) {
        return "Only http:// and https:// URLs are allowed in shared Chrome.";
      }
    }
  }
  return value;
};

const sha256Bytes = (value: string): Effect.Effect<Uint8Array> =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return new Uint8Array(digest);
  });

const timingSafeEqualBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
};

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const READS_PAGE_KINDS = new Set<OpenBotClientBrowserCommand["kind"]>([
  "open",
  "open_tab",
  "navigate",
  "wait_for",
]);
const ACTS_ON_PAGE_KINDS = new Set<OpenBotClientBrowserCommand["kind"]>([
  "click",
  "type",
  "press",
  "press_key",
  "scroll",
]);

export const makeBotClientBrowser = Effect.fn("OpenBot.clientBrowser")(function* (
  changed: () => void,
  timing: BotClientBrowserTiming = {},
) {
  const random = yield* SecureRandom.SecureRandom;
  const clock = yield* Clock.Clock;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const presenceMs = timing.presenceMs ?? CLIENT_BROWSER_PRESENCE_TTL_MS;
  const reconnectMs = timing.reconnectMs ?? CLIENT_BROWSER_RECONNECT_WAIT_MS;
  const commandMs = timing.commandMs ?? CLIENT_BROWSER_COMMAND_TIMEOUT_MS;
  const tokenPersistLock = Semaphore.makeUnsafe(1);
  const tokensFilePath =
    timing.stateDir && Option.isSome(fsOpt) && Option.isSome(pathOpt)
      ? pathOpt.value.join(timing.stateDir, TOKENS_FILE_NAME)
      : null;

  const sessions = new Map<string, SessionPresence>();
  const pending = new Map<string, PendingBrowserCommand>();
  const pollWaiters = new Map<string, Set<Deferred.Deferred<void>>>();
  const deliverers = new Set<ClientBrowserCommandDeliver>();
  const tokens = new Map<string, StoredExtensionToken>();
  let orderSeq = 0;
  let closed = false;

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
    if (closed || tokensFilePath === null || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
      return;
    }
    const fs = fsOpt.value;
    const path = pathOpt.value;
    yield* tokenPersistLock
      .withPermit(
        Effect.gen(function* () {
          if (closed) return;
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

  const interruptTimerFiber = (fiber: Fiber.Fiber<void, never> | null) => {
    if (fiber !== null) runFork(Fiber.interrupt(fiber));
  };

  const clearSessionTimers = (session: SessionPresence) => {
    interruptTimerFiber(session.expiryFiber);
    session.expiryFiber = null;
    interruptTimerFiber(session.reconnectFiber);
    session.reconnectFiber = null;
  };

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

  const endSession = (sessionId: string, reason: string, emitChanged = true) => {
    const existing = sessions.get(sessionId);
    if (existing) {
      clearSessionTimers(existing);
      sessions.delete(sessionId);
    }
    failPendingForSession(sessionId, "not-shared", reason);
    if (existing && emitChanged) changed();
  };

  const schedulePresenceExpiry = (session: SessionPresence) => {
    interruptTimerFiber(session.expiryFiber);
    const fiber = runFork(
      Effect.sleep(Duration.millis(presenceMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (sessions.get(session.sessionId) !== session) return;
            session.expiryFiber = null;
            endSession(session.sessionId, "");
          }),
        ),
      ),
    );
    session.expiryFiber = fiber;
  };

  const scheduleReconnectExpiry = (session: SessionPresence) => {
    if (session.reconnectFiber !== null) return;
    const fiber = runFork(
      Effect.sleep(Duration.millis(reconnectMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (sessions.get(session.sessionId) !== session) return;
            session.reconnectFiber = null;
            endSession(session.sessionId, "");
          }),
        ),
      ),
    );
    session.reconnectFiber = fiber;
  };

  const deliverToSubscribers = (
    memberId: string,
    sessionId: string,
    command: OpenBotClientBrowserPendingCommand,
  ): boolean => {
    let delivered = false;
    for (const deliver of deliverers) {
      delivered = deliver(memberId, sessionId, command) || delivered;
    }
    return delivered;
  };

  const subscribe = (deliver: ClientBrowserCommandDeliver): (() => void) => {
    deliverers.add(deliver);
    return () => {
      deliverers.delete(deliver);
    };
  };

  const pruneExpired = (nowMs: number) => {
    let removed = false;
    for (const [sessionId, session] of sessions) {
      const expired =
        session.expiresAtMs <= nowMs ||
        (session.reconnectExpiresAtMs !== null && session.reconnectExpiresAtMs <= nowMs);
      if (expired) {
        clearSessionTimers(session);
        sessions.delete(sessionId);
        failPendingForSession(sessionId, "not-shared", "");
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
    const pendingCount = memberId
      ? [...pending.values()].filter((entry) => entry.item.memberId === memberId).length
      : pending.size;
    return {
      sessions: list,
      pendingCount,
    };
  };

  const sharedTabs = (memberId = OPENBOT_LOCAL_MEMBER_ID) => {
    pruneExpired(clock.currentTimeMillisUnsafe());
    const memberHash = clientBrowserMemberHash(memberId);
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
      const expectedMemberHash = clientBrowserMemberHash(memberId);
      const providedMemberHash = parts[0] ?? "";
      const chromeKey = parts[1] ?? "";
      const rawTabId = parts.slice(2).join(":");
      if (providedMemberHash !== expectedMemberHash || !chromeKey || !rawTabId) return null;
      const session = [...sessions.values()].find(
        (s) => s.chromeKey === chromeKey && s.memberId === memberId,
      );
      return session ? { session, rawTabId } : null;
    }
    const matching = [...sessions.values()]
      .filter((s) => s.memberId === memberId)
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
    const validated = validateCommand(input.command);
    if (typeof validated === "string") {
      return yield* refused(validated);
    }

    const nowMs = yield* Clock.currentTimeMillis;
    pruneExpired(nowMs);
    const memberId = input.memberId ?? OPENBOT_LOCAL_MEMBER_ID;
    const memberSessions = [...sessions.values()]
      .filter((s) => s.memberId === memberId)
      .sort((a, b) => b.order - a.order);
    if (memberSessions.length === 0) {
      return yield* notFound(formatClientBrowserFailure("not-shared"));
    }
    const session = input.sessionId
      ? memberSessions.find((s) => s.sessionId === input.sessionId)
      : input.chromeKey
        ? memberSessions.find((s) => s.chromeKey === input.chromeKey)
        : memberSessions[0];
    if (!session) {
      return yield* notFound(formatClientBrowserFailure("not-found"));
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
      agentName: input.agentName.slice(0, CLIENT_BROWSER_LIMITS.agentName),
      command: validated,
      createdAt: isoFromMs(nowMs),
    };
    const entry: PendingBrowserCommand = { item, undelivered: null, deferred };
    pending.set(requestId, entry);

    if (deliverers.size > 0) {
      const delivered = deliverToSubscribers(session.memberId, session.sessionId, item);
      if (!delivered) {
        if (session.status === "reconnecting") {
          entry.undelivered = item;
        } else {
          pending.delete(requestId);
          return yield* notFound(formatClientBrowserFailure("not-shared"));
        }
      }
    } else if (session.status === "reconnecting") {
      entry.undelivered = item;
    }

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
      return yield* failed(formatClientBrowserFailure("timeout"));
    }
    if (!outcome.value.ok) {
      const message = formatClientBrowserFailure(outcome.value.code, outcome.value.error);
      if (outcome.value.code === "denied") {
        return yield* refused(message);
      }
      if (outcome.value.code === "not-found" || outcome.value.code === "not-shared") {
        return yield* notFound(message);
      }
      return yield* failed(message);
    }
    return outcome.value.result;
  });

  const executeWithAutoSnapshot = Effect.fn("BotClientBrowser.executeWithAutoSnapshot")(
    function* (input: {
      readonly memberId?: string;
      readonly sessionId?: string;
      readonly chromeKey?: string;
      readonly agentId: string;
      readonly agentName: string;
      readonly command: OpenBotClientBrowserCommand;
      readonly snapshot?: boolean;
    }): Effect.fn.Return<
      {
        readonly result: OpenBotClientBrowserResultData;
        readonly snapshot?: OpenBotClientBrowserResultData;
        readonly snapshotError?: string;
      },
      OpenBotChannelError
    > {
      const result = yield* requestCommand({
        ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.chromeKey !== undefined ? { chromeKey: input.chromeKey } : {}),
        agentId: input.agentId,
        agentName: input.agentName,
        command: input.command,
      });
      const autoRead =
        (READS_PAGE_KINDS.has(input.command.kind) &&
          !(input.command.kind === "wait_for" && input.command.text === undefined)) ||
        (input.snapshot === true && ACTS_ON_PAGE_KINDS.has(input.command.kind));
      if (!autoRead) return { result };

      const targetTabId =
        input.command.kind === "open" || input.command.kind === "open_tab"
          ? result.tab?.id
          : "tabId" in input.command
            ? input.command.tabId
            : undefined;
      if (!targetTabId) return { result };

      const followUp = yield* requestCommand({
        ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.chromeKey !== undefined ? { chromeKey: input.chromeKey } : {}),
        agentId: input.agentId,
        agentName: input.agentName,
        command: { kind: "snapshot", tabId: targetTabId },
      }).pipe(
        Effect.map((snap) => ({ ok: true as const, snap })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error: error.message })),
      );
      return followUp.ok
        ? { result, snapshot: followUp.snap }
        : { result, snapshotError: followUp.error };
    },
  );

  const runScript = Effect.fn("BotClientBrowser.runScript")(function* (input: {
    readonly memberId?: string;
    readonly sessionId?: string;
    readonly chromeKey?: string;
    readonly agentId: string;
    readonly agentName: string;
    readonly tabId: string;
    readonly steps: ReadonlyArray<OpenBotClientBrowserScriptStep>;
    readonly stopOnError?: boolean;
    readonly finalSnapshot?: boolean;
  }): Effect.fn.Return<
    {
      readonly status: "completed" | "error" | "tab_closed";
      readonly steps: number;
      readonly results: ReadonlyArray<OpenBotClientBrowserResultData>;
      readonly url?: string;
      readonly error?: string;
      readonly snapshot?: OpenBotClientBrowserResultData;
      readonly snapshotError?: string;
    },
    OpenBotChannelError
  > {
    const decodedSteps = decodeClientBrowserScriptStepsOption(input.steps);
    if (Option.isNone(decodedSteps)) {
      return yield* refused(
        `Invalid Chrome script steps. Pass 1 to ${CLIENT_BROWSER_LIMITS.scriptSteps} supported steps (evaluate is not supported).`,
      );
    }
    const stopOnError = input.stopOnError !== false;
    let executed = 0;
    let currentUrl: string | undefined;
    let latestSnapshot: OpenBotClientBrowserResultData | null = null;
    const stepResults: OpenBotClientBrowserResultData[] = [];
    let status: "completed" | "error" | "tab_closed" = "completed";
    let scriptError: string | undefined;

    for (const step of decodedSteps.value) {
      let command: OpenBotClientBrowserCommand;
      switch (step.action) {
        case "navigate":
          command = {
            kind: "navigate",
            tabId: input.tabId,
            ...(step.url !== undefined ? { url: step.url } : {}),
            ...(step.direction !== undefined ? { direction: step.direction } : {}),
          };
          break;
        case "click":
          if (!step.target) {
            return yield* refused("click step requires target.");
          }
          command = { kind: "click", tabId: input.tabId, target: step.target };
          break;
        case "type":
          if (!step.target) {
            return yield* refused("type step requires target.");
          }
          command = {
            kind: "type",
            tabId: input.tabId,
            target: step.target,
            text: step.text ?? "",
            ...(step.submit !== undefined ? { submit: step.submit } : {}),
          };
          break;
        case "press":
        case "press_key":
          if (!step.key) {
            return yield* refused(`${step.action} step requires key.`);
          }
          command = { kind: step.action, tabId: input.tabId, key: step.key };
          break;
        case "scroll":
          command = {
            kind: "scroll",
            tabId: input.tabId,
            deltaX: step.deltaX ?? 0,
            deltaY: step.deltaY ?? 0,
          };
          break;
        case "wait_for":
          command = {
            kind: "wait_for",
            tabId: input.tabId,
            ...(step.text !== undefined ? { text: step.text } : {}),
            ...(step.ms !== undefined ? { ms: step.ms } : {}),
          };
          break;
        case "snapshot":
          command = { kind: "snapshot", tabId: input.tabId };
          break;
      }

      latestSnapshot = null;
      const outcome = yield* requestCommand({
        ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.chromeKey !== undefined ? { chromeKey: input.chromeKey } : {}),
        agentId: input.agentId,
        agentName: input.agentName,
        command,
      }).pipe(
        Effect.map((result) => ({ ok: true as const, result })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      );
      executed += 1;
      if (!outcome.ok) {
        if (outcome.error.reason === "not-found") {
          status = "tab_closed";
        } else {
          status = "error";
        }
        scriptError = redactRoutineError(outcome.error.message);
        if (stopOnError || status === "tab_closed") break;
        continue;
      }
      stepResults.push(outcome.result);
      if (outcome.result.tab?.url) currentUrl = outcome.result.tab.url;
      if (step.action === "snapshot") latestSnapshot = outcome.result;
    }

    let finalSnap: OpenBotClientBrowserResultData | undefined;
    let snapshotError: string | undefined;
    if (input.finalSnapshot !== false && status !== "tab_closed") {
      if (latestSnapshot !== null) {
        finalSnap = latestSnapshot;
      } else {
        const read = yield* requestCommand({
          ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
          ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
          ...(input.chromeKey !== undefined ? { chromeKey: input.chromeKey } : {}),
          agentId: input.agentId,
          agentName: input.agentName,
          command: { kind: "snapshot", tabId: input.tabId },
        }).pipe(
          Effect.map((snap) => ({ ok: true as const, snap })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error: error.message })),
        );
        if (read.ok) finalSnap = read.snap;
        else snapshotError = read.error;
      }
    }

    return {
      status,
      steps: executed,
      results: stepResults,
      ...(currentUrl !== undefined ? { url: currentUrl } : {}),
      ...(scriptError !== undefined ? { error: scriptError } : {}),
      ...(finalSnap !== undefined ? { snapshot: finalSnap } : {}),
      ...(snapshotError !== undefined ? { snapshotError } : {}),
    };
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
        const decodedTabs = decodeClientBrowserTabsOption(input.tabs);
        if (Option.isNone(decodedTabs)) {
          return yield* refused(
            `Invalid Chrome presence tabs (at most ${CLIENT_BROWSER_LIMITS.tabs} tabs with valid ids, titles, and URLs).`,
          );
        }
        const existing = sessions.get(input.sessionId);
        if (!input.sharing || (existing && existing.memberId !== memberId)) {
          endSession(input.sessionId, "", false);
        }
        if (input.sharing) {
          const kept = sessions.get(input.sessionId);
          if (kept) interruptTimerFiber(kept.expiryFiber);
          const chromeKey = kept?.chromeKey ?? clientBrowserChromeKey(input.sessionId);
          const nextSession: SessionPresence = {
            sessionId: input.sessionId,
            chromeKey,
            memberId,
            tabs: decodedTabs.value.map((t) => ({ ...t })),
            status: kept?.reconnectFiber ? "reconnecting" : "connected",
            order: kept?.order ?? ++orderSeq,
            connectedAt: kept?.connectedAt ?? nowIso,
            lastSeenAt: nowIso,
            expiresAtMs: nowMs + presenceMs,
            reconnectExpiresAtMs: kept?.reconnectExpiresAtMs ?? null,
            expiryFiber: null,
            reconnectFiber: kept?.reconnectFiber ?? null,
          };
          sessions.set(input.sessionId, nextSession);
          schedulePresenceExpiry(nextSession);
        }
        changed();
        return { _tag: "snapshot" as const, snapshot: snapshot(input.memberId) };
      }

      case "connectionLost": {
        const existing = sessions.get(input.sessionId);
        if (existing && existing.reconnectExpiresAtMs === null) {
          existing.status = "reconnecting";
          existing.reconnectExpiresAtMs = nowMs + reconnectMs;
          scheduleReconnectExpiry(existing);
          changed();
        }
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }

      case "connectionBack": {
        const existing = sessions.get(input.sessionId);
        const memberId = input.memberId ?? existing?.memberId;
        if (existing && (!memberId || existing.memberId === memberId)) {
          interruptTimerFiber(existing.reconnectFiber);
          existing.reconnectFiber = null;
          existing.status = "connected";
          existing.lastSeenAt = nowIso;
          existing.expiresAtMs = nowMs + presenceMs;
          existing.reconnectExpiresAtMs = null;
          schedulePresenceExpiry(existing);
          for (const entry of pending.values()) {
            if (entry.item.sessionId !== existing.sessionId || entry.undelivered === null) continue;
            if (
              deliverers.size > 0 &&
              deliverToSubscribers(existing.memberId, existing.sessionId, entry.undelivered)
            ) {
              entry.undelivered = null;
            }
          }
          wakePollWaiters(existing.sessionId);
          changed();
        }
        return { _tag: "snapshot" as const, snapshot: snapshot(input.memberId) };
      }

      case "disconnectSession": {
        endSession(input.sessionId, "", false);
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
        if (input.requestId.length > CLIENT_BROWSER_LIMITS.commandId) {
          return yield* refused("Invalid requestId length.");
        }
        if (input.error !== undefined && input.error.length > CLIENT_BROWSER_LIMITS.error) {
          return yield* refused(`Error text exceeds ${CLIENT_BROWSER_LIMITS.error} characters.`);
        }
        if (input.ok && input.result !== undefined) {
          const validResult = decodeClientBrowserResultOption(input.result);
          if (Option.isNone(validResult)) {
            return yield* refused("Command result exceeds client browser limits.");
          }
        }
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
                error: input.error ?? "",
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
        interruptTimerFiber(session.reconnectFiber);
        session.reconnectFiber = null;
        session.status = "connected";
        session.lastSeenAt = isoFromMs(nowMs);
        session.expiresAtMs = nowMs + presenceMs;
        session.reconnectExpiresAtMs = null;
        schedulePresenceExpiry(session);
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
        schedulePresenceExpiry(activeAfter);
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
    endSession(sessionId, "", false);
    changed();
    return snapshot(memberId);
  });

  const close = Effect.fn("BotClientBrowser.close")(function* () {
    closed = true;
    for (const session of sessions.values()) {
      clearSessionTimers(session);
      failPendingForSession(session.sessionId, "not-shared", "");
    }
    for (const sessionId of pollWaiters.keys()) {
      wakePollWaiters(sessionId);
    }
    sessions.clear();
    pending.clear();
    pollWaiters.clear();
    deliverers.clear();
    tokens.clear();
    yield* tokenPersistLock.withPermit(Effect.void);
  });

  return {
    snapshot,
    sharedTabs,
    resolveTabTarget,
    requestCommand,
    executeWithAutoSnapshot,
    runScript,
    subscribe,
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
