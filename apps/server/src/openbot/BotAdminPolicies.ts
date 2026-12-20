import { OpenBotChannelError } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  OPENBOT_ADMIN_POLICY_LIMITS,
  OpenBotHostAdminPolicies,
  OpenBotServerAuditEntry,
  type OpenBotAdminPoliciesAction,
  type OpenBotAdminPoliciesPatch,
  type OpenBotAdminPoliciesResult,
  type OpenBotAdminPoliciesSnapshot,
  type OpenBotAgentPolicyOverrides,
  type OpenBotAuditOutcome,
  type OpenBotNotificationRule,
} from "../../../../packages/contracts/src/openbotAdminPolicies.ts";

export const BOT_ADMIN_POLICIES_FILE = "openbot-admin-policies-v1.json";
export const BOT_SERVER_AUDIT_FILE = "openbot-server-audit-v1.jsonl";

const RECENT_AUDIT_SNAPSHOT_LIMIT = 20;
const DEFAULT_AUDIT_LIST_LIMIT = 100;

export interface BotAdminPoliciesOptions {
  readonly stateDir: string;
  readonly changed?: () => void;
  readonly now?: () => number;
  readonly systemTimezone?: () => string;
  readonly maxAuditEntries?: number;
}

export interface AppendAuditInput {
  readonly actor: string;
  readonly action: string;
  readonly target: string;
  readonly summary: string;
  readonly outcome?: OpenBotAuditOutcome;
}

export interface ListAuditInput {
  readonly limit?: number;
  readonly action?: string;
  readonly actor?: string;
  readonly search?: string;
}

const PersistedAdminPolicies = Schema.Struct({
  version: Schema.Literal(1),
  updatedAt: Schema.String,
  policies: OpenBotHostAdminPolicies,
});
type PersistedAdminPolicies = typeof PersistedAdminPolicies.Type;

const PersistedAdminPoliciesJson = Schema.fromJsonString(PersistedAdminPolicies);
const decodePersistedPolicies = Schema.decodeUnknownEffect(PersistedAdminPoliciesJson);
const encodePersistedPolicies = Schema.encodeEffect(PersistedAdminPoliciesJson);

const AuditEntryJson = Schema.fromJsonString(OpenBotServerAuditEntry);
const decodeAuditLine = Schema.decodeUnknownEffect(AuditEntryJson);
const encodeAuditLine = Schema.encodeEffect(AuditEntryJson);

const DEFAULT_POLICIES: OpenBotHostAdminPolicies = {
  sharedPersonality: "",
  sharedInstructions: "",
  timezone: null,
  maxTurnsPerRun: null,
  maxAgents: null,
  browsingMemoryEnabled: true,
  showAcpNotes: false,
  defaultLocale: null,
  notificationDefaults: { mode: "all", sound: true },
  notificationExceptions: {},
  agentAccessMatrix: {},
};

const isOpenBotChannelError = Schema.is(OpenBotChannelError);

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const failed = (error: unknown, fallback: string) =>
  isOpenBotChannelError(error)
    ? error
    : new OpenBotChannelError({
        reason: "failed",
        message: error instanceof Error && error.message.length > 0 ? error.message : fallback,
      });

const defaultSystemTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const isValidIanaTimezone = (timezone: string): boolean => {
  if (timezone.length === 0 || timezone.length > OPENBOT_ADMIN_POLICY_LIMITS.timezone) {
    return false;
  }
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return formatter.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
};

const clampAuditText = (value: string, maxLength: number): string => {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return trimmed.slice(0, maxLength);
};

const clonePolicies = (policies: OpenBotHostAdminPolicies): OpenBotHostAdminPolicies => ({
  sharedPersonality: policies.sharedPersonality,
  sharedInstructions: policies.sharedInstructions,
  timezone: policies.timezone,
  maxTurnsPerRun: policies.maxTurnsPerRun,
  maxAgents: policies.maxAgents,
  browsingMemoryEnabled: policies.browsingMemoryEnabled,
  showAcpNotes: policies.showAcpNotes ?? false,
  defaultLocale: policies.defaultLocale ?? null,
  notificationDefaults: { ...policies.notificationDefaults },
  notificationExceptions: Object.fromEntries(
    Object.entries(policies.notificationExceptions).map(([key, rule]) => [key, { ...rule }]),
  ),
  agentAccessMatrix: Object.fromEntries(
    Object.entries(policies.agentAccessMatrix).map(([agentId, overrides]) => [
      agentId,
      { ...overrides },
    ]),
  ),
});

const sanitizeAgentOverrides = (
  overrides: OpenBotAgentPolicyOverrides,
): OpenBotAgentPolicyOverrides => ({
  ...(overrides.allowComputerUse !== undefined
    ? { allowComputerUse: overrides.allowComputerUse }
    : {}),
  ...(overrides.allowNewChat !== undefined ? { allowNewChat: overrides.allowNewChat } : {}),
  ...(overrides.allowExternalMessaging !== undefined
    ? { allowExternalMessaging: overrides.allowExternalMessaging }
    : {}),
  ...(overrides.browserProfileId !== undefined
    ? { browserProfileId: overrides.browserProfileId }
    : {}),
  ...(overrides.voiceId !== undefined ? { voiceId: overrides.voiceId } : {}),
  ...(overrides.accentColor !== undefined ? { accentColor: overrides.accentColor } : {}),
});

export const makeBotAdminPolicies = Effect.fn("OpenBot.adminPolicies")(function* (
  options: BotAdminPoliciesOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const policyLock = yield* Semaphore.make(1);
  const auditLock = yield* Semaphore.make(1);

  const nowIso = () =>
    isoFromMs((options.now ?? (() => DateTime.toEpochMillis(DateTime.nowUnsafe())))());
  const resolveSystemTimezone = options.systemTimezone ?? defaultSystemTimezone;
  const maxAuditEntries = Math.max(
    1,
    Math.min(10_000, options.maxAuditEntries ?? OPENBOT_ADMIN_POLICY_LIMITS.auditEntries),
  );

  const policiesPath = path.join(options.stateDir, BOT_ADMIN_POLICIES_FILE);
  const auditPath = path.join(options.stateDir, BOT_SERVER_AUDIT_FILE);

  let policies: OpenBotHostAdminPolicies = clonePolicies(DEFAULT_POLICIES);
  let updatedAt = nowIso();
  let auditEntries: OpenBotServerAuditEntry[] = [];

  if (yield* fs.exists(policiesPath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(policiesPath).pipe(Effect.orElseSucceed(() => ""));
    if (raw.trim().length > 0) {
      const decoded = yield* decodePersistedPolicies(raw).pipe(
        Effect.orElseSucceed(() => null as PersistedAdminPolicies | null),
      );
      if (decoded) {
        policies = clonePolicies(decoded.policies);
        updatedAt = decoded.updatedAt;
      }
    }
  }

  if (yield* fs.exists(auditPath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(auditPath).pipe(Effect.orElseSucceed(() => ""));
    const parsed: OpenBotServerAuditEntry[] = [];
    for (const line of raw.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      const entry = yield* decodeAuditLine(trimmed).pipe(
        Effect.orElseSucceed(() => null as OpenBotServerAuditEntry | null),
      );
      if (entry) parsed.push(entry);
    }
    auditEntries = parsed.slice(-maxAuditEntries);
  }

  const atomicWriteFile = Effect.fn("OpenBot.adminPoliciesAtomicWrite")(function* (
    targetPath: string,
    content: string,
  ) {
    yield* fs
      .makeDirectory(path.dirname(targetPath), { recursive: true })
      .pipe(
        Effect.mapError((error) => failed(error, "Could not create admin policies directory.")),
      );
    const tmpSuffix = yield* random.uuidV4();
    const tmpPath = `${targetPath}.${tmpSuffix}.tmp`;
    yield* fs
      .writeFileString(tmpPath, content)
      .pipe(Effect.mapError((error) => failed(error, "Could not write admin policies file.")));
    yield* fs.rename(tmpPath, targetPath).pipe(
      Effect.tapError(() => fs.remove(tmpPath).pipe(Effect.ignore)),
      Effect.mapError((error) => failed(error, "Could not commit admin policies file.")),
    );
  });

  const persistPolicies = Effect.fn("OpenBot.adminPoliciesPersist")(function* (
    nextPolicies: OpenBotHostAdminPolicies,
    nextUpdatedAt: string,
  ) {
    const payload: PersistedAdminPolicies = {
      version: 1,
      updatedAt: nextUpdatedAt,
      policies: nextPolicies,
    };
    const encoded = yield* encodePersistedPolicies(payload).pipe(
      Effect.mapError((error) => failed(error, "Could not encode host admin policies.")),
    );
    yield* atomicWriteFile(policiesPath, `${encoded}\n`);
    policies = clonePolicies(nextPolicies);
    updatedAt = nextUpdatedAt;
  });

  const rewriteAuditFile = Effect.fn("OpenBot.adminPoliciesRewriteAudit")(function* (
    entries: readonly OpenBotServerAuditEntry[],
  ) {
    const lines: string[] = [];
    for (const entry of entries) {
      const encoded = yield* encodeAuditLine(entry).pipe(
        Effect.mapError((error) => failed(error, "Could not encode server audit entry.")),
      );
      lines.push(encoded);
    }
    const content = lines.length > 0 ? `${lines.join("\n")}\n` : "";
    yield* atomicWriteFile(auditPath, content);
  });

  const appendAudit = Effect.fn("OpenBot.adminPoliciesAppendAudit")(function* (
    input: AppendAuditInput,
  ): Effect.fn.Return<OpenBotServerAuditEntry, OpenBotChannelError> {
    return yield* auditLock.withPermit(
      Effect.gen(function* () {
        const entry: OpenBotServerAuditEntry = {
          id: yield* random.uuidV4(),
          at: nowIso(),
          actor: clampAuditText(input.actor || "system", 256) || "system",
          action: clampAuditText(input.action || "unknown", 256) || "unknown",
          target: clampAuditText(input.target || "host", 256) || "host",
          summary: clampAuditText(input.summary, OPENBOT_ADMIN_POLICY_LIMITS.auditText),
          outcome: input.outcome ?? "succeeded",
        };
        const nextEntries = [...auditEntries, entry];
        if (nextEntries.length > maxAuditEntries) {
          const rotated = nextEntries.slice(-maxAuditEntries);
          yield* rewriteAuditFile(rotated);
          auditEntries = rotated;
        } else {
          const encoded = yield* encodeAuditLine(entry).pipe(
            Effect.mapError((error) => failed(error, "Could not encode server audit entry.")),
          );
          yield* fs
            .makeDirectory(path.dirname(auditPath), { recursive: true })
            .pipe(
              Effect.mapError((error) => failed(error, "Could not create audit log directory.")),
            );
          yield* fs
            .writeFileString(auditPath, `${encoded}\n`, { flag: "a" })
            .pipe(
              Effect.mapError((error) => failed(error, "Could not append server audit entry.")),
            );
          auditEntries = nextEntries;
        }
        return entry;
      }),
    );
  });

  const listAudit = (input: ListAuditInput = {}) => {
    const limit = Math.max(1, Math.min(maxAuditEntries, input.limit ?? DEFAULT_AUDIT_LIST_LIMIT));
    const actionFilter = input.action?.trim().toLowerCase() ?? "";
    const actorFilter = input.actor?.trim().toLowerCase() ?? "";
    const searchFilter = input.search?.trim().toLowerCase() ?? "";

    const newestFirst = [...auditEntries].reverse();
    const filtered = newestFirst.filter((entry) => {
      if (actionFilter.length > 0 && !entry.action.toLowerCase().includes(actionFilter)) {
        return false;
      }
      if (actorFilter.length > 0 && !entry.actor.toLowerCase().includes(actorFilter)) {
        return false;
      }
      if (searchFilter.length > 0) {
        const haystack =
          `${entry.actor} ${entry.action} ${entry.target} ${entry.summary} ${entry.outcome}`.toLowerCase();
        if (!haystack.includes(searchFilter)) return false;
      }
      return true;
    });

    return {
      entries: filtered.slice(0, limit),
      total: filtered.length,
    };
  };

  const clearAudit = Effect.fn("OpenBot.adminPoliciesClearAudit")(function* () {
    yield* auditLock.withPermit(
      Effect.gen(function* () {
        yield* rewriteAuditFile([]);
        auditEntries = [];
      }),
    );
    options.changed?.();
  });

  const snapshot = (): OpenBotAdminPoliciesSnapshot => ({
    policies: clonePolicies(policies),
    systemTimezone: resolveSystemTimezone(),
    auditCount: auditEntries.length,
    recentAudit: auditEntries.slice(-RECENT_AUDIT_SNAPSHOT_LIMIT).reverse(),
    updatedAt,
  });

  const updatePolicies = Effect.fn("OpenBot.adminPoliciesUpdate")(function* (
    patch: OpenBotAdminPoliciesPatch,
    actor = "owner",
  ) {
    return yield* policyLock.withPermit(
      Effect.gen(function* () {
        if (patch.timezone !== undefined && patch.timezone !== null) {
          if (!isValidIanaTimezone(patch.timezone)) {
            return yield* refused(`Invalid timezone "${patch.timezone}".`);
          }
        }
        if (patch.maxTurnsPerRun !== undefined && patch.maxTurnsPerRun !== null) {
          if (
            !Number.isInteger(patch.maxTurnsPerRun) ||
            patch.maxTurnsPerRun < 1 ||
            patch.maxTurnsPerRun > OPENBOT_ADMIN_POLICY_LIMITS.maxTurnsPerRun
          ) {
            return yield* refused(
              `maxTurnsPerRun must be between 1 and ${OPENBOT_ADMIN_POLICY_LIMITS.maxTurnsPerRun}.`,
            );
          }
        }
        if (patch.maxAgents !== undefined && patch.maxAgents !== null) {
          if (
            !Number.isInteger(patch.maxAgents) ||
            patch.maxAgents < 1 ||
            patch.maxAgents > OPENBOT_ADMIN_POLICY_LIMITS.maxAgents
          ) {
            return yield* refused(
              `maxAgents must be between 1 and ${OPENBOT_ADMIN_POLICY_LIMITS.maxAgents}.`,
            );
          }
        }
        if (
          patch.sharedPersonality !== undefined &&
          patch.sharedPersonality.length > OPENBOT_ADMIN_POLICY_LIMITS.sharedPersonality
        ) {
          return yield* refused("sharedPersonality exceeds maximum length.");
        }
        if (
          patch.sharedInstructions !== undefined &&
          patch.sharedInstructions.length > OPENBOT_ADMIN_POLICY_LIMITS.sharedInstructions
        ) {
          return yield* refused("sharedInstructions exceeds maximum length.");
        }

        const changedFields: string[] = [];
        const next: OpenBotHostAdminPolicies = clonePolicies(policies);
        if (
          patch.sharedPersonality !== undefined &&
          patch.sharedPersonality !== next.sharedPersonality
        ) {
          changedFields.push("sharedPersonality");
        }
        if (
          patch.sharedInstructions !== undefined &&
          patch.sharedInstructions !== next.sharedInstructions
        ) {
          changedFields.push("sharedInstructions");
        }
        if (patch.timezone !== undefined && patch.timezone !== next.timezone) {
          changedFields.push("timezone");
        }
        if (patch.maxTurnsPerRun !== undefined && patch.maxTurnsPerRun !== next.maxTurnsPerRun) {
          changedFields.push("maxTurnsPerRun");
        }
        if (patch.maxAgents !== undefined && patch.maxAgents !== next.maxAgents) {
          changedFields.push("maxAgents");
        }
        if (
          patch.browsingMemoryEnabled !== undefined &&
          patch.browsingMemoryEnabled !== next.browsingMemoryEnabled
        ) {
          changedFields.push("browsingMemoryEnabled");
        }
        if (
          patch.showAcpNotes !== undefined &&
          patch.showAcpNotes !== (next.showAcpNotes ?? false)
        ) {
          changedFields.push("showAcpNotes");
        }
        if (
          patch.defaultLocale !== undefined &&
          patch.defaultLocale !== (next.defaultLocale ?? null)
        ) {
          changedFields.push("defaultLocale");
        }
        if (
          patch.notificationDefaults !== undefined &&
          (patch.notificationDefaults.mode !== next.notificationDefaults.mode ||
            patch.notificationDefaults.sound !== next.notificationDefaults.sound)
        ) {
          changedFields.push("notificationDefaults");
        }

        const merged: OpenBotHostAdminPolicies = {
          sharedPersonality: patch.sharedPersonality ?? next.sharedPersonality,
          sharedInstructions: patch.sharedInstructions ?? next.sharedInstructions,
          timezone: patch.timezone !== undefined ? patch.timezone : next.timezone,
          maxTurnsPerRun:
            patch.maxTurnsPerRun !== undefined ? patch.maxTurnsPerRun : next.maxTurnsPerRun,
          maxAgents: patch.maxAgents !== undefined ? patch.maxAgents : next.maxAgents,
          browsingMemoryEnabled: patch.browsingMemoryEnabled ?? next.browsingMemoryEnabled,
          showAcpNotes:
            patch.showAcpNotes !== undefined ? patch.showAcpNotes : (next.showAcpNotes ?? false),
          defaultLocale:
            patch.defaultLocale !== undefined
              ? patch.defaultLocale?.trim() || null
              : (next.defaultLocale ?? null),
          notificationDefaults: patch.notificationDefaults
            ? { ...patch.notificationDefaults }
            : next.notificationDefaults,
          notificationExceptions: next.notificationExceptions,
          agentAccessMatrix: next.agentAccessMatrix,
        };

        yield* persistPolicies(merged, nowIso());
        if (changedFields.length > 0) {
          yield* appendAudit({
            actor,
            action: "policies.update",
            target: "host",
            summary: `Updated host policies: ${changedFields.join(", ")}`,
            outcome: "succeeded",
          });
        }
        options.changed?.();
        return snapshot();
      }),
    );
  });

  const setNotificationException = Effect.fn("OpenBot.adminPoliciesSetNotificationException")(
    function* (scopeKey: string, rule: OpenBotNotificationRule, actor = "owner") {
      return yield* policyLock.withPermit(
        Effect.gen(function* () {
          const trimmedKey = scopeKey.trim();
          if (trimmedKey.length === 0) {
            return yield* refused("Notification scope key is required.");
          }
          const existingKeys = Object.keys(policies.notificationExceptions);
          if (
            !(trimmedKey in policies.notificationExceptions) &&
            existingKeys.length >= OPENBOT_ADMIN_POLICY_LIMITS.notificationExceptions
          ) {
            return yield* refused("Notification exception limit reached.");
          }
          const next = clonePolicies(policies);
          const nextExceptions: Record<string, OpenBotNotificationRule> = {
            ...next.notificationExceptions,
            [trimmedKey]: { mode: rule.mode, sound: rule.sound },
          };
          yield* persistPolicies({ ...next, notificationExceptions: nextExceptions }, nowIso());
          yield* appendAudit({
            actor,
            action: "notification.set-exception",
            target: trimmedKey,
            summary: `Set notification rule for ${trimmedKey} to mode=${rule.mode}, sound=${String(rule.sound)}`,
            outcome: "succeeded",
          });
          options.changed?.();
          return snapshot();
        }),
      );
    },
  );

  const removeNotificationException = Effect.fn("OpenBot.adminPoliciesRemoveNotificationException")(
    function* (scopeKey: string, actor = "owner") {
      return yield* policyLock.withPermit(
        Effect.gen(function* () {
          const trimmedKey = scopeKey.trim();
          if (!(trimmedKey in policies.notificationExceptions)) {
            return snapshot();
          }
          const next = clonePolicies(policies);
          const { [trimmedKey]: _removed, ...rest } = next.notificationExceptions;
          yield* persistPolicies({ ...next, notificationExceptions: rest }, nowIso());
          yield* appendAudit({
            actor,
            action: "notification.remove-exception",
            target: trimmedKey,
            summary: `Removed notification exception for ${trimmedKey}`,
            outcome: "succeeded",
          });
          options.changed?.();
          return snapshot();
        }),
      );
    },
  );

  const setAgentOverrides = Effect.fn("OpenBot.adminPoliciesSetAgentOverrides")(function* (
    agentId: string,
    overrides: OpenBotAgentPolicyOverrides | null,
    actor = "owner",
  ) {
    return yield* policyLock.withPermit(
      Effect.gen(function* () {
        const trimmedAgentId = agentId.trim();
        if (trimmedAgentId.length === 0) {
          return yield* refused("Agent id is required.");
        }
        const next = clonePolicies(policies);
        let nextMatrix: Record<string, OpenBotAgentPolicyOverrides>;
        let summary: string;
        if (overrides === null) {
          const { [trimmedAgentId]: _removed, ...rest } = next.agentAccessMatrix;
          nextMatrix = rest;
          summary = `Cleared policy overrides for agent ${trimmedAgentId}`;
        } else {
          const cleaned = sanitizeAgentOverrides(overrides);
          nextMatrix = {
            ...next.agentAccessMatrix,
            [trimmedAgentId]: cleaned,
          };
          summary = `Updated policy overrides for agent ${trimmedAgentId}`;
        }
        yield* persistPolicies({ ...next, agentAccessMatrix: nextMatrix }, nowIso());
        yield* appendAudit({
          actor,
          action: "agent.set-overrides",
          target: `agent:${trimmedAgentId}`,
          summary,
          outcome: "succeeded",
        });
        options.changed?.();
        return snapshot();
      }),
    );
  });

  const turnPromptBlock = (): string | null => {
    const sections: string[] = [];
    const personality = policies.sharedPersonality.trim();
    const instructions = policies.sharedInstructions.trim();
    if (personality.length > 0) {
      sections.push(`## Shared Personality\n${personality}`);
    }
    if (instructions.length > 0) {
      sections.push(`## Shared Instructions\n${instructions}`);
    }
    if (sections.length === 0) return null;
    return `<openbot_host_policies>\n${sections.join("\n\n")}\n</openbot_host_policies>`;
  };

  const effectiveTimezone = (): string => policies.timezone ?? resolveSystemTimezone();

  const effectiveNotificationRule = (scopeKey: string): OpenBotNotificationRule => {
    const exception = policies.notificationExceptions[scopeKey];
    return exception ? { ...exception } : { ...policies.notificationDefaults };
  };

  const agentOverrides = (agentId: string): OpenBotAgentPolicyOverrides => {
    const entry = policies.agentAccessMatrix[agentId];
    return entry ? { ...entry } : {};
  };

  const action = Effect.fn("OpenBot.adminPoliciesAction")(function* (
    input: OpenBotAdminPoliciesAction,
  ): Effect.fn.Return<OpenBotAdminPoliciesResult, OpenBotChannelError> {
    switch (input._tag) {
      case "updatePolicies": {
        const next = yield* updatePolicies(input.patch, input.actor);
        return { _tag: "snapshot", snapshot: next };
      }
      case "setNotificationException": {
        const next = yield* setNotificationException(input.scopeKey, input.rule, input.actor);
        return { _tag: "snapshot", snapshot: next };
      }
      case "removeNotificationException": {
        const next = yield* removeNotificationException(input.scopeKey, input.actor);
        return { _tag: "snapshot", snapshot: next };
      }
      case "setAgentOverrides": {
        const next = yield* setAgentOverrides(input.agentId, input.overrides, input.actor);
        return { _tag: "snapshot", snapshot: next };
      }
      case "listAudit": {
        const listed = listAudit(input);
        return { _tag: "audit", entries: listed.entries, total: listed.total };
      }
      case "clearAudit": {
        yield* clearAudit();
        return { _tag: "snapshot", snapshot: snapshot() };
      }
    }
  });

  return {
    snapshot,
    policies: () => clonePolicies(policies),
    updatePolicies,
    setNotificationException,
    removeNotificationException,
    setAgentOverrides,
    appendAudit,
    listAudit,
    clearAudit,
    turnPromptBlock,
    effectiveTimezone,
    effectiveNotificationRule,
    agentOverrides,
    action,
  };
});
