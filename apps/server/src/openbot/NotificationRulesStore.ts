import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

export const NOTIFICATION_KINDS = [
  "input",
  "approval",
  "sign-in",
  "browser",
  "reply",
  "failed",
  "workflow",
  "channel",
  "thread",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NEEDS_ME_NOTIFICATION_KINDS: readonly NotificationKind[] = [
  "input",
  "approval",
  "sign-in",
  "browser",
];
export const MUTE_EXEMPT_NOTIFICATION_KINDS: readonly NotificationKind[] = ["input", "approval"];
const UPDATE_NOTIFICATION_KINDS: readonly NotificationKind[] = [
  "reply",
  "failed",
  "workflow",
  "channel",
  "thread",
];

export const NOTIFICATION_DEVICES = ["computer", "phone"] as const;
export type NotificationDevice = (typeof NOTIFICATION_DEVICES)[number];
export type NotificationDevices = Record<NotificationDevice, boolean>;

export const NOTIFICATION_RULE_LEVELS = [
  "default",
  "all",
  "needs-me",
  "nothing",
  "custom",
] as const;
export type NotificationRuleLevel = (typeof NOTIFICATION_RULE_LEVELS)[number];
export type ServerNotificationLevel = "all" | "needs-me" | "nothing";

export const NOTIFICATION_SCOPES = ["server", "agent", "channel"] as const;
export type NotificationScope = (typeof NOTIFICATION_SCOPES)[number];

export const NOTIFICATION_SERVER_SCOPE_ID = "server";
export const DEFAULT_NOTIFICATION_MEMBER_KEY = "default";

export const NOTIFICATION_AWAY_SECONDS = [30, 60, 120, 300, 600] as const;
export const DEFAULT_NOTIFICATION_AWAY_SECONDS = 30;
export const DESKTOP_USE_MS = DEFAULT_NOTIFICATION_AWAY_SECONDS * 1_000;
export const LONGEST_AWAY_MS = Math.max(...NOTIFICATION_AWAY_SECONDS) * 1_000;
export const NOTIFICATION_EXCEPTION_LIMIT = 1000;
export const NOTIFICATION_RULES_FILENAME = "openbot-notification-rules.json";

export const ALL_NOTIFICATION_DEVICES: NotificationDevices = { computer: true, phone: true };

export interface NotificationMute {
  readonly until: number | null;
}

export interface NotificationException {
  readonly scope: NotificationScope;
  readonly id: string;
  readonly level: NotificationRuleLevel;
  readonly kinds: readonly NotificationKind[];
  readonly devices: NotificationDevices;
  readonly mute: NotificationMute | null;
}

export interface NotificationDefaults {
  readonly kinds: readonly NotificationKind[];
  readonly phoneOnlyWhenAway: boolean;
  readonly awayAfterSeconds: number;
  readonly updatedAt: number;
  readonly onlyMyAgents?: boolean;
}

export interface NotificationRules {
  readonly saved: boolean;
  readonly defaults: NotificationDefaults;
  readonly exceptions: readonly NotificationException[];
  readonly otherMembersAgentIds?: readonly string[];
}

export interface NotificationTarget {
  readonly kind: NotificationKind;
  readonly agentId: string | null;
  readonly channelId: string | null;
}

export interface RemoveNotificationExceptionInput {
  readonly scope: NotificationScope;
  readonly id: string;
}

export interface SavedNotificationRules {
  readonly defaults: NotificationDefaults;
  readonly exceptions: readonly NotificationException[];
}

export type PushSkipReason =
  | "in-voice-call"
  | "session-open"
  | "muted"
  | "rule-blocked"
  | "desktop-active";

export interface ShouldPushInput {
  readonly rules: NotificationRules;
  readonly target: NotificationTarget;
  readonly device: NotificationDevice;
  readonly nowMs: number;
  readonly hiddenAgent?: boolean;
  readonly inVoiceCall?: boolean;
  readonly connected?: boolean;
  readonly away?: boolean;
  readonly sendWhileOpen?: boolean;
  readonly mutedUntilSeconds?: number | null;
  readonly lastDesktopActivityMs?: number | null;
  readonly atHostComputer?: boolean;
  readonly hostIdleMs?: number | null;
  readonly fallbackAwayAfterMs?: number;
}

export interface PushDecision {
  readonly allowed: boolean;
  readonly reason: "allowed" | PushSkipReason;
  readonly awayAfterMs: number | null;
}

export class NotificationRulesStoreError extends Schema.TaggedError<NotificationRulesStoreError>()(
  "NotificationRulesStoreError",
  {
    operation: Schema.String,
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Notification rules ${this.operation} failed for ${this.path}.`;
  }
}

const IDENTIFIER_PATTERN = /^[^\p{Cc}]{1,128}$/u;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonEffect = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === "string" && NOTIFICATION_KINDS.some((kind) => kind === value);
}

export function knownNotificationKinds(value: unknown): NotificationKind[] | null {
  if (!Array.isArray(value) || value.length > 64) return null;
  return NOTIFICATION_KINDS.filter((kind) => value.includes(kind));
}

function isRuleLevel(value: unknown): value is NotificationRuleLevel {
  return typeof value === "string" && NOTIFICATION_RULE_LEVELS.some((level) => level === value);
}

function isScope(value: unknown): value is NotificationScope {
  return typeof value === "string" && NOTIFICATION_SCOPES.some((scope) => scope === value);
}

function isAwaySeconds(value: unknown): value is number {
  return (
    typeof value === "number" && NOTIFICATION_AWAY_SECONDS.some((seconds) => seconds === value)
  );
}

export function notificationScopeKey(scope: Pick<NotificationException, "scope" | "id">): string {
  return `${scope.scope}:${scope.id}`;
}

export function kindsForLevel(level: ServerNotificationLevel): NotificationKind[] {
  if (level === "all") return [...NOTIFICATION_KINDS];
  if (level === "needs-me") return [...NEEDS_ME_NOTIFICATION_KINDS];
  return [];
}

export function levelForKinds(kinds: readonly NotificationKind[]): ServerNotificationLevel {
  if (kinds.some((kind) => UPDATE_NOTIFICATION_KINDS.includes(kind))) return "all";
  if (kinds.some((kind) => NEEDS_ME_NOTIFICATION_KINDS.includes(kind))) return "needs-me";
  return "nothing";
}

export function defaultNotificationDefaults(): NotificationDefaults {
  return {
    kinds: [...NOTIFICATION_KINDS],
    phoneOnlyWhenAway: true,
    awayAfterSeconds: DEFAULT_NOTIFICATION_AWAY_SECONDS,
    updatedAt: 0,
  };
}

export function defaultNotificationRules(): NotificationRules {
  return {
    saved: false,
    defaults: defaultNotificationDefaults(),
    exceptions: [],
  };
}

export function notificationException(
  scope: NotificationScope,
  id: string,
  level: NotificationRuleLevel,
  kinds: readonly NotificationKind[] = [],
): NotificationException {
  return {
    scope,
    id,
    level,
    kinds: [...kinds],
    devices: { ...ALL_NOTIFICATION_DEVICES },
    mute: null,
  };
}

export function decodeNotificationDefaults(value: unknown): NotificationDefaults | null {
  if (!isRecord(value)) return null;
  const kinds = knownNotificationKinds(value.kinds);
  const { phoneOnlyWhenAway, awayAfterSeconds, updatedAt, onlyMyAgents } = value;
  if (
    !kinds ||
    typeof phoneOnlyWhenAway !== "boolean" ||
    !isAwaySeconds(awayAfterSeconds) ||
    typeof updatedAt !== "number" ||
    !Number.isSafeInteger(updatedAt) ||
    updatedAt < 0 ||
    (onlyMyAgents !== undefined && typeof onlyMyAgents !== "boolean")
  ) {
    return null;
  }
  return {
    kinds,
    phoneOnlyWhenAway,
    awayAfterSeconds,
    updatedAt,
    ...(onlyMyAgents ? { onlyMyAgents } : {}),
  };
}

export function decodeNotificationException(value: unknown): NotificationException | null {
  if (!isRecord(value)) return null;
  const { scope, id, level, devices, mute } = value;
  if (!isScope(scope) || !isRuleLevel(level)) return null;
  if (scope === "server" ? id !== NOTIFICATION_SERVER_SCOPE_ID : !isIdentifier(id)) return null;
  if (typeof id !== "string") return null;
  const kinds = knownNotificationKinds(value.kinds);
  if (!kinds || !isRecord(devices)) return null;
  if (typeof devices.computer !== "boolean" || typeof devices.phone !== "boolean") return null;
  let decodedMute: NotificationMute | null;
  if (mute === null) {
    decodedMute = null;
  } else if (isRecord(mute)) {
    const until = mute.until;
    if (until === null) {
      decodedMute = { until: null };
    } else if (typeof until === "number" && Number.isSafeInteger(until) && until > 0) {
      decodedMute = { until };
    } else {
      return null;
    }
  } else {
    return null;
  }
  return {
    scope,
    id,
    level,
    kinds,
    devices: { computer: devices.computer, phone: devices.phone },
    mute: decodedMute,
  };
}

export function findNotificationException(
  rules: Pick<NotificationRules, "exceptions">,
  scope: NotificationScope,
  id: string,
): NotificationException | undefined {
  return rules.exceptions.find((exception) => exception.scope === scope && exception.id === id);
}

function exceptionChain(
  rules: NotificationRules,
  target: Omit<NotificationTarget, "kind">,
): NotificationException[] {
  const chain: NotificationException[] = [];
  const channel = target.channelId
    ? findNotificationException(rules, "channel", target.channelId)
    : undefined;
  const agent = target.agentId
    ? findNotificationException(rules, "agent", target.agentId)
    : undefined;
  const server = findNotificationException(rules, "server", NOTIFICATION_SERVER_SCOPE_ID);
  if (channel) chain.push(channel);
  if (agent) chain.push(agent);
  if (server) chain.push(server);
  return chain;
}

function exceptionKinds(exception: NotificationException): readonly NotificationKind[] | null {
  switch (exception.level) {
    case "default":
      return null;
    case "custom":
      return exception.kinds;
    default:
      return kindsForLevel(exception.level);
  }
}

export function notificationMuteActive(
  exception: Pick<NotificationException, "mute">,
  nowMs: number,
): boolean {
  return exception.mute !== null && (exception.mute.until === null || exception.mute.until > nowMs);
}

export function effectiveNotificationKinds(
  rules: NotificationRules,
  target: Omit<NotificationTarget, "kind">,
): readonly NotificationKind[] {
  for (const exception of exceptionChain(rules, target)) {
    const kinds = exceptionKinds(exception);
    if (kinds) return kinds;
  }
  return rules.defaults.kinds;
}

export function otherMembersAgentMuted(rules: NotificationRules, agentId: string | null): boolean {
  return (
    rules.defaults.onlyMyAgents === true &&
    agentId !== null &&
    (rules.otherMembersAgentIds?.includes(agentId) ?? false)
  );
}

export function notificationAllowed(
  rules: NotificationRules,
  target: NotificationTarget,
  device: NotificationDevice,
  nowMs: number,
): boolean {
  if (target.kind !== "channel" && otherMembersAgentMuted(rules, target.agentId)) return false;
  const chain = exceptionChain(rules, target);
  if (chain.some((exception) => !exception.devices[device])) return false;
  if (
    !MUTE_EXEMPT_NOTIFICATION_KINDS.includes(target.kind) &&
    chain.some((exception) => notificationMuteActive(exception, nowMs))
  ) {
    return false;
  }
  return effectiveNotificationKinds(rules, target).includes(target.kind);
}

export function notificationRulesAllow(
  rules: NotificationRules,
  target: NotificationTarget,
  device: NotificationDevice,
  nowMs: number,
  hiddenAgent = false,
): boolean {
  if (!notificationAllowed(rules, target, device, nowMs)) return false;
  if (!hiddenAgent || target.agentId === null) return true;
  const own = findNotificationException(rules, "agent", target.agentId);
  return (
    (own !== undefined && own.level !== "default") ||
    NEEDS_ME_NOTIFICATION_KINDS.includes(target.kind)
  );
}

export function notificationRulesQuietAgents(
  rules: NotificationRules,
  agentIds: Iterable<string>,
  device: NotificationDevice,
  nowMs: number,
): Set<string> {
  const quiet = new Set<string>();
  for (const agentId of agentIds) {
    const allowsAnything = NOTIFICATION_KINDS.some((kind) =>
      notificationAllowed(rules, { kind, agentId, channelId: null }, device, nowMs),
    );
    if (otherMembersAgentMuted(rules, agentId) || !allowsAnything) {
      quiet.add(agentId);
    }
  }
  return quiet;
}

export function notificationRulesAwayAfterMs(rules: NotificationRules): number | null {
  return rules.defaults.phoneOnlyWhenAway ? rules.defaults.awayAfterSeconds * 1_000 : null;
}

export function putNotificationException(
  rules: NotificationRules,
  exception: NotificationException,
): NotificationRules {
  const others = rules.exceptions.filter(
    (entry) => notificationScopeKey(entry) !== notificationScopeKey(exception),
  );
  return { ...rules, saved: true, exceptions: [...others, exception] };
}

export function removeNotificationException(
  rules: NotificationRules,
  scope: NotificationScope,
  id: string,
): NotificationRules {
  return {
    ...rules,
    saved: true,
    exceptions: rules.exceptions.filter((entry) => entry.scope !== scope || entry.id !== id),
  };
}

export function evaluatePushDecision(input: ShouldPushInput): PushDecision {
  const awayAfterMs = input.device === "phone" ? notificationRulesAwayAfterMs(input.rules) : null;

  if (input.inVoiceCall) {
    return { allowed: false, reason: "in-voice-call", awayAfterMs };
  }
  if (input.connected && !input.away && !input.sendWhileOpen) {
    return { allowed: false, reason: "session-open", awayAfterMs };
  }
  if (
    input.mutedUntilSeconds !== undefined &&
    input.mutedUntilSeconds !== null &&
    input.mutedUntilSeconds * 1_000 > input.nowMs
  ) {
    return { allowed: false, reason: "muted", awayAfterMs };
  }
  if (
    !notificationRulesAllow(
      input.rules,
      input.target,
      input.device,
      input.nowMs,
      input.hiddenAgent ?? false,
    )
  ) {
    return { allowed: false, reason: "rule-blocked", awayAfterMs };
  }

  if (input.device === "phone" && awayAfterMs !== null) {
    const desktopRecentlyActive =
      input.lastDesktopActivityMs !== undefined &&
      input.lastDesktopActivityMs !== null &&
      input.nowMs - input.lastDesktopActivityMs < awayAfterMs;
    const hostRecentlyActive =
      input.atHostComputer === true ||
      (input.hostIdleMs !== undefined &&
        input.hostIdleMs !== null &&
        input.hostIdleMs < awayAfterMs);
    if (desktopRecentlyActive || hostRecentlyActive) {
      return { allowed: false, reason: "desktop-active", awayAfterMs };
    }
  }

  return { allowed: true, reason: "allowed", awayAfterMs };
}

export function shouldPush(input: ShouldPushInput): boolean {
  return evaluatePushDecision(input).allowed;
}

function limitExceptions(exceptions: readonly NotificationException[]): NotificationException[] {
  const kept = [...exceptions];
  while (kept.length > NOTIFICATION_EXCEPTION_LIMIT) {
    const oldest = kept.findIndex((exception) => exception.scope !== "server");
    kept.splice(oldest < 0 ? 0 : oldest, 1);
  }
  return kept;
}

function decodeSavedRules(value: unknown): SavedNotificationRules | null {
  if (!isRecord(value) || !Array.isArray(value.exceptions)) return null;
  const defaults = decodeNotificationDefaults(value.defaults);
  if (!defaults) return null;
  const exceptions = new Map<string, NotificationException>();
  for (const entry of value.exceptions) {
    const exception = decodeNotificationException(entry);
    if (exception) exceptions.set(notificationScopeKey(exception), exception);
  }
  return { defaults, exceptions: limitExceptions([...exceptions.values()]) };
}

function decodeStoredFile(parsed: unknown): Record<string, SavedNotificationRules> | null {
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.members)) return null;
  const entries: Array<[string, SavedNotificationRules]> = [];
  for (const [key, value] of Object.entries(parsed.members)) {
    const saved = decodeSavedRules(value);
    if (saved) entries.push([key, saved]);
  }
  return Object.fromEntries(entries);
}

export interface NotificationRulesStoreOptions {
  readonly stateDir: string;
  readonly filename?: string;
  readonly otherMembersAgentIds?: (memberKey: string) => readonly string[];
  readonly fallbackAwayAfterMs?: number;
}

export interface StoreShouldPushInput extends Omit<
  ShouldPushInput,
  "rules" | "nowMs" | "lastDesktopActivityMs"
> {
  readonly memberKey?: string;
  readonly excludeSessionId?: string;
  readonly nowMs?: number;
  readonly lastDesktopActivityMs?: number | null;
}

export interface NotificationRulesStore {
  readonly filePath: string;
  readonly load: () => Effect.Effect<void, NotificationRulesStoreError>;
  readonly get: (memberKey?: string) => NotificationRules;
  readonly getSaved: (memberKey?: string) => NotificationRules | null;
  readonly set: (
    rules: Pick<NotificationRules, "defaults" | "exceptions">,
    memberKey?: string,
  ) => Effect.Effect<NotificationRules, NotificationRulesStoreError>;
  readonly setDefaults: (
    defaults: NotificationDefaults,
    memberKey?: string,
  ) => Effect.Effect<NotificationRules, NotificationRulesStoreError>;
  readonly setException: (
    exception: NotificationException,
    memberKey?: string,
  ) => Effect.Effect<NotificationRules, NotificationRulesStoreError>;
  readonly removeException: (
    input: RemoveNotificationExceptionInput,
    memberKey?: string,
  ) => Effect.Effect<NotificationRules, NotificationRulesStoreError>;
  readonly removeMember: (memberKey: string) => Effect.Effect<void, NotificationRulesStoreError>;
  readonly recordComputerInput: (
    sessionId: string,
    memberKey: string,
    idleSeconds: number,
    nowMs?: number,
  ) => void;
  readonly lastDesktopUse: (
    memberKey: string,
    excludeSessionId?: string,
    nowMs?: number,
  ) => number | null;
  readonly evaluatePush: (input: StoreShouldPushInput) => PushDecision;
  readonly shouldPush: (input: StoreShouldPushInput) => boolean;
  readonly subscribe: (
    listener: (memberKey: string, rules: NotificationRules) => void,
  ) => () => void;
}

export const makeNotificationRulesStore = Effect.fn("NotificationRulesStore.make")(function* (
  options: NotificationRulesStoreOptions,
): Effect.fn.Return<NotificationRulesStore, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const clock = yield* Clock.Clock;
  const writes = yield* Semaphore.make(1);

  const filePath = path.join(options.stateDir, options.filename ?? NOTIFICATION_RULES_FILENAME);
  const otherMembersAgentIds = options.otherMembersAgentIds ?? (() => []);
  const fallbackAwayAfterMs = options.fallbackAwayAfterMs ?? DESKTOP_USE_MS;

  let members: Readonly<Record<string, SavedNotificationRules>> = {};
  const listeners = new Set<(memberKey: string, rules: NotificationRules) => void>();
  const computerInput = new Map<string, { readonly memberKey: string; readonly atMs: number }>();

  const withOtherMembers = (memberKey: string, rules: NotificationRules): NotificationRules => {
    const others = otherMembersAgentIds(memberKey);
    return others.length > 0 ? { ...rules, otherMembersAgentIds: [...others] } : rules;
  };

  const getSaved = (memberKey = DEFAULT_NOTIFICATION_MEMBER_KEY): NotificationRules | null => {
    const saved = members[memberKey];
    return saved
      ? withOtherMembers(memberKey, {
          saved: true,
          defaults: { ...saved.defaults, kinds: [...saved.defaults.kinds] },
          exceptions: saved.exceptions.map((entry) => ({
            ...entry,
            kinds: [...entry.kinds],
            devices: { ...entry.devices },
            mute: entry.mute ? { ...entry.mute } : null,
          })),
        })
      : null;
  };

  const get = (memberKey = DEFAULT_NOTIFICATION_MEMBER_KEY): NotificationRules =>
    getSaved(memberKey) ?? withOtherMembers(memberKey, defaultNotificationRules());

  const writeMembers = Effect.fn("NotificationRulesStore.write")(function* (
    nextMembers: Readonly<Record<string, SavedNotificationRules>>,
  ) {
    const dir = path.dirname(filePath);
    yield* fs
      .makeDirectory(dir, { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new NotificationRulesStoreError({ operation: "mkdir", path: dir, cause }),
        ),
      );
    const tmpPath = `${filePath}.tmp`;
    const serialized = `${encodeJson({ version: 1, members: nextMembers })}\n`;
    yield* fs
      .writeFileString(tmpPath, serialized)
      .pipe(
        Effect.mapError(
          (cause) => new NotificationRulesStoreError({ operation: "write", path: tmpPath, cause }),
        ),
      );
    yield* fs
      .rename(tmpPath, filePath)
      .pipe(
        Effect.mapError(
          (cause) =>
            new NotificationRulesStoreError({ operation: "rename", path: filePath, cause }),
        ),
      );
    members = nextMembers;
  });

  const load = Effect.fn("NotificationRulesStore.load")(function* () {
    const exists = yield* fs
      .exists(filePath)
      .pipe(
        Effect.mapError(
          (cause) => new NotificationRulesStoreError({ operation: "stat", path: filePath, cause }),
        ),
      );
    if (!exists) return;
    const raw = yield* fs
      .readFileString(filePath)
      .pipe(
        Effect.mapError(
          (cause) => new NotificationRulesStoreError({ operation: "read", path: filePath, cause }),
        ),
      );
    const parsed = yield* decodeJsonEffect(raw).pipe(Effect.orElseSucceed(() => null));
    if (parsed === null) return;
    const decoded = decodeStoredFile(parsed);
    if (decoded) {
      members = decoded;
    }
  });

  const change = Effect.fn("NotificationRulesStore.change")(function* (
    memberKey: string,
    update: (current: NotificationRules) => NotificationRules | null,
  ) {
    const saved = yield* writes.withPermits(1)(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const next = update(get(memberKey));
          if (!next) return null;
          const normalized: SavedNotificationRules = {
            defaults: { ...next.defaults, kinds: [...next.defaults.kinds] },
            exceptions: limitExceptions(next.exceptions),
          };
          yield* writeMembers({ ...members, [memberKey]: normalized });
          return normalized;
        }),
      ),
    );
    if (!saved) return get(memberKey);
    const nextRules = get(memberKey);
    for (const listener of listeners) listener(memberKey, nextRules);
    return nextRules;
  });

  const set = (
    rules: Pick<NotificationRules, "defaults" | "exceptions">,
    memberKey = DEFAULT_NOTIFICATION_MEMBER_KEY,
  ) =>
    change(memberKey, (current) => ({
      ...current,
      saved: true,
      defaults: { ...rules.defaults, kinds: [...rules.defaults.kinds] },
      exceptions: rules.exceptions.map((entry) => ({
        ...entry,
        kinds: [...entry.kinds],
        devices: { ...entry.devices },
        mute: entry.mute ? { ...entry.mute } : null,
      })),
    }));

  const setDefaults = (
    defaults: NotificationDefaults,
    memberKey = DEFAULT_NOTIFICATION_MEMBER_KEY,
  ) =>
    change(memberKey, (current) =>
      current.saved && defaults.updatedAt < current.defaults.updatedAt
        ? null
        : { ...current, saved: true, defaults: { ...defaults, kinds: [...defaults.kinds] } },
    );

  const setException = (
    exception: NotificationException,
    memberKey = DEFAULT_NOTIFICATION_MEMBER_KEY,
  ) => change(memberKey, (current) => putNotificationException(current, exception));

  const removeException = (
    input: RemoveNotificationExceptionInput,
    memberKey = DEFAULT_NOTIFICATION_MEMBER_KEY,
  ) => change(memberKey, (current) => removeNotificationException(current, input.scope, input.id));

  const removeMember = Effect.fn("NotificationRulesStore.removeMember")(function* (
    memberKey: string,
  ) {
    yield* writes.withPermits(1)(
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (!members[memberKey]) return;
          const { [memberKey]: _removed, ...rest } = members;
          yield* writeMembers(rest);
        }),
      ),
    );
  });

  const recordComputerInput = (
    sessionId: string,
    memberKey: string,
    idleSeconds: number,
    nowMs = clock.currentTimeMillisUnsafe(),
  ): void => {
    const kept = Math.max(fallbackAwayAfterMs, LONGEST_AWAY_MS);
    for (const [other, entry] of computerInput) {
      if (nowMs - entry.atMs >= kept) computerInput.delete(other);
    }
    const atMs = nowMs - idleSeconds * 1_000;
    if (nowMs - atMs < kept) {
      computerInput.set(sessionId, { memberKey, atMs });
    } else {
      computerInput.delete(sessionId);
    }
  };

  const lastDesktopUse = (
    memberKey: string,
    excludeSessionId?: string,
    nowMs = clock.currentTimeMillisUnsafe(),
  ): number | null => {
    const kept = Math.max(fallbackAwayAfterMs, LONGEST_AWAY_MS);
    let latest: number | null = null;
    for (const [sessionId, entry] of computerInput) {
      if (nowMs - entry.atMs >= kept) {
        computerInput.delete(sessionId);
        continue;
      }
      if (sessionId === excludeSessionId || entry.memberKey !== memberKey) continue;
      if (latest === null || entry.atMs > latest) {
        latest = entry.atMs;
      }
    }
    return latest;
  };

  const evaluatePush = (input: StoreShouldPushInput): PushDecision => {
    const memberKey = input.memberKey ?? DEFAULT_NOTIFICATION_MEMBER_KEY;
    const nowMs = input.nowMs ?? clock.currentTimeMillisUnsafe();
    const trackedDesktopMs = lastDesktopUse(memberKey, input.excludeSessionId, nowMs);
    const explicitDesktopMs = input.lastDesktopActivityMs ?? null;
    const lastDesktopActivityMs =
      trackedDesktopMs === null
        ? explicitDesktopMs
        : explicitDesktopMs === null
          ? trackedDesktopMs
          : Math.max(trackedDesktopMs, explicitDesktopMs);

    return evaluatePushDecision({
      ...input,
      rules: get(memberKey),
      nowMs,
      lastDesktopActivityMs,
      fallbackAwayAfterMs,
    });
  };

  const subscribe = (
    listener: (memberKey: string, rules: NotificationRules) => void,
  ): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    filePath,
    load,
    get,
    getSaved,
    set,
    setDefaults,
    setException,
    removeException,
    removeMember,
    recordComputerInput,
    lastDesktopUse,
    evaluatePush,
    shouldPush: (input) => evaluatePush(input).allowed,
    subscribe,
  };
});
