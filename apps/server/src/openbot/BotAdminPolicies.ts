import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  OPENBOT_ADMIN_POLICY_LIMITS,
  OPENBOT_AGENT_DEFAULTS_LIMITS,
  OPENBOT_AGENT_MEMORY_LIMITS,
  OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS,
  OPENBOT_DEFAULT_AGENT_DEFAULTS,
  OPENBOT_DEFAULT_BUSY_MESSAGE_MODE,
  OPENBOT_DEFAULT_CLAUDE_COMPACT_WINDOW_TOKENS,
  OPENBOT_DEFAULT_CONTEXT_COMPACTION_SIZE,
  OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS,
  OPENBOT_MEDIA_APPROVAL_CREDITS_MAX,
  OPENBOT_MEDIA_APPROVAL_CREDITS_MIN,
  OPENBOT_MEDIA_APPROVAL_LIMITS,
  OpenBotHostAdminPolicies,
  OpenBotServerAuditEntry,
  isOpenBotAutomationRunsPerHour,
  isOpenBotCompactWindowTokens,
  isOpenBotPlanStartAfterMs,
  openBotAgentDefaultChoiceValues,
  type OpenBotAdminPoliciesAction,
  type OpenBotAdminPoliciesPatch,
  type OpenBotAdminPoliciesResult,
  type OpenBotAdminPoliciesSnapshot,
  type OpenBotAgentDefaultChoice,
  type OpenBotAgentDefaultSetting,
  type OpenBotAgentDefaults,
  type OpenBotAgentDefaultsAgentValues,
  type OpenBotAgentDefaultsOverview,
  type OpenBotAgentDefaultsPatch,
  type OpenBotAgentMemoryLimit,
  type OpenBotAgentPolicyOverrides,
  type OpenBotApprovalRequestId,
  type OpenBotAuditOutcome,
  type OpenBotBrowserComputerSharing,
  type OpenBotBusyMessageMode,
  type OpenBotClaudeCompactWindowSetting,
  type OpenBotContextCompactionSize,
  type OpenBotContextCompactionSizeProvider,
  type OpenBotContextCompactionSizes,
  type OpenBotCreditMediaKind,
  type OpenBotCreditsHold,
  type OpenBotCreditsHoldAction,
  type OpenBotMediaApprovalChoice,
  type OpenBotMediaApprovalCreditsPatch,
  type OpenBotMediaApprovalCreditsSetting,
  type OpenBotMediaApprovalOffer,
  type OpenBotMediaApprovalRead,
  type OpenBotNotificationRule,
  type OpenBotPlanCardSettings,
} from "../../../../packages/contracts/src/openbotAdminPolicies.ts";

export const BOT_ADMIN_POLICIES_FILE = "openbot-admin-policies-v1.json";
export const BOT_SERVER_AUDIT_FILE = "openbot-server-audit-v1.jsonl";

const RECENT_AUDIT_SNAPSHOT_LIMIT = 20;
const DEFAULT_AUDIT_LIST_LIMIT = 100;
const MEDIA_MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const MEDIA_SPEC_VALUE_PATTERN = /^[A-Za-z0-9:.]{1,16}$/;

export interface OpenBotCreditAsksPerson {
  readonly id: string;
  readonly canAdminister: boolean;
}

export interface PendingCreditsHoldWallet {
  readonly agentsAllowed?: () => boolean;
  readonly enableAgents?: () => Effect.Effect<void, OpenBotChannelError>;
  readonly balance?: () => Effect.Effect<number | null, OpenBotChannelError>;
  readonly own?: () => Effect.Effect<number | null, OpenBotChannelError>;
}

export interface CreditsHoldResolution {
  readonly action: "continue" | "skip" | "mute";
  readonly enabled?: boolean;
  readonly own?: boolean;
  readonly automatic?: boolean;
  readonly person?: OpenBotCreditAsksPerson | null;
}

export interface PendingMediaApprovalRegistration {
  readonly agentId: string;
  readonly requestId: OpenBotApprovalRequestId;
  readonly offer: OpenBotMediaApprovalOffer;
  readonly onRespond?: (choice: OpenBotMediaApprovalChoice) => void;
}

export interface PendingCreditsHoldRegistration {
  readonly agentId: string;
  readonly requestId: OpenBotApprovalRequestId;
  readonly threadId: string;
  readonly turnId: string;
  readonly call: {
    readonly kind: OpenBotCreditMediaKind;
    readonly cost: number;
  };
  readonly balance: number | null;
  readonly own: number | null;
  readonly wallet?: PendingCreditsHoldWallet;
  readonly onResolve?: (resolution: CreditsHoldResolution) => void;
}

export interface BotAdminPoliciesOptions {
  readonly stateDir: string;
  readonly changed?: () => void;
  readonly now?: () => number;
  readonly systemTimezone?: () => string;
  readonly maxAuditEntries?: number;
  readonly listAgentIds?: () => readonly string[];
  readonly onAgentDefaultsChanged?: (previous: OpenBotAgentDefaults) => void;
  readonly onCompactionSizeChanged?: () => void;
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
  turnLimit: null,
  maxAgents: OPENBOT_ADMIN_POLICY_LIMITS.defaultMaxAgents,
  agentTaskLimit: null,
  agentMemoryLimit: null,
  browsingMemoryEnabled: true,
  showAcpNotes: false,
  defaultLocale: null,
  notificationDefaults: { mode: "all", sound: true },
  notificationExceptions: {},
  agentAccessMatrix: {},
  agentDefaults: { ...OPENBOT_DEFAULT_AGENT_DEFAULTS },
  busyMessageMode: OPENBOT_DEFAULT_BUSY_MESSAGE_MODE,
  browserComputerSharing: { sharing: false },
  browserComputerSharingByServer: {},
  claudeCompactWindow: OPENBOT_DEFAULT_CLAUDE_COMPACT_WINDOW_TOKENS,
  contextCompactionSizes: {},
  mediaApprovalCredits: { ...OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS },
  creditsAskMutedMembers: [],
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

const isContextCompactionSizeProvider = (
  value: string,
): value is OpenBotContextCompactionSizeProvider =>
  (OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS as readonly string[]).includes(value);

const isMediaModelId = (value: string): boolean => MEDIA_MODEL_ID_PATTERN.test(value);

const isMediaSpecValue = (value: string): boolean => MEDIA_SPEC_VALUE_PATTERN.test(value);

const isValidMediaApprovalCredits = (value: number): boolean =>
  Number.isSafeInteger(value) &&
  value >= OPENBOT_MEDIA_APPROVAL_CREDITS_MIN &&
  value <= OPENBOT_MEDIA_APPROVAL_CREDITS_MAX;

const creditsSum = (values: readonly number[]): number =>
  Math.round(values.reduce((total, value) => total + value, 0) * 1000) / 1000;

const approvalKey = (agentId: string, requestId: OpenBotApprovalRequestId): string =>
  `${agentId}\u0000${typeof requestId}:${String(requestId)}`;

const sanitizeContextCompactionSizes = (
  saved: Readonly<Record<string, number | null>> | undefined,
): Record<string, number | null> => {
  if (!saved) return {};
  const result: Record<string, number | null> = {};
  for (const [provider, tokens] of Object.entries(saved)) {
    if (
      isContextCompactionSizeProvider(provider) &&
      provider !== "claude" &&
      isOpenBotCompactWindowTokens(tokens)
    ) {
      result[provider] = tokens;
    }
  }
  return result;
};

const cloneAgentDefaults = (defaults: OpenBotAgentDefaults | undefined): OpenBotAgentDefaults => ({
  allowAutomation: defaults?.allowAutomation ?? OPENBOT_DEFAULT_AGENT_DEFAULTS.allowAutomation,
  allowNewChat: defaults?.allowNewChat ?? OPENBOT_DEFAULT_AGENT_DEFAULTS.allowNewChat,
  quickAcknowledgement:
    defaults?.quickAcknowledgement ?? OPENBOT_DEFAULT_AGENT_DEFAULTS.quickAcknowledgement,
  planStartAfterMs:
    defaults !== undefined && isOpenBotPlanStartAfterMs(defaults.planStartAfterMs)
      ? defaults.planStartAfterMs
      : OPENBOT_DEFAULT_AGENT_DEFAULTS.planStartAfterMs,
  automationRunsPerHour:
    defaults !== undefined && isOpenBotAutomationRunsPerHour(defaults.automationRunsPerHour)
      ? defaults.automationRunsPerHour
      : OPENBOT_DEFAULT_AGENT_DEFAULTS.automationRunsPerHour,
  commitCoAuthor: defaults?.commitCoAuthor ?? OPENBOT_DEFAULT_AGENT_DEFAULTS.commitCoAuthor,
});

const cloneMediaApprovalCredits = (
  setting: OpenBotMediaApprovalCreditsSetting | undefined,
): OpenBotMediaApprovalCreditsSetting => ({
  agents: setting?.agents ?? OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS.agents,
  askWhenBlocked: setting?.askWhenBlocked ?? OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS.askWhenBlocked,
  credits:
    setting !== undefined && isValidMediaApprovalCredits(setting.credits)
      ? setting.credits
      : OPENBOT_DEFAULT_MEDIA_APPROVAL_CREDITS.credits,
  imageModel: setting?.imageModel && isMediaModelId(setting.imageModel) ? setting.imageModel : null,
  videoModel: setting?.videoModel && isMediaModelId(setting.videoModel) ? setting.videoModel : null,
});

const sameAgentDefaults = (a: OpenBotAgentDefaults, b: OpenBotAgentDefaults): boolean =>
  a.allowAutomation === b.allowAutomation &&
  a.allowNewChat === b.allowNewChat &&
  a.quickAcknowledgement === b.quickAcknowledgement &&
  a.planStartAfterMs === b.planStartAfterMs &&
  a.automationRunsPerHour === b.automationRunsPerHour &&
  a.commitCoAuthor === b.commitCoAuthor;

const sameMediaApprovalCredits = (
  a: OpenBotMediaApprovalCreditsSetting,
  b: OpenBotMediaApprovalCreditsSetting,
): boolean =>
  a.agents === b.agents &&
  a.askWhenBlocked === b.askWhenBlocked &&
  a.credits === b.credits &&
  a.imageModel === b.imageModel &&
  a.videoModel === b.videoModel;

const clonePolicies = (policies: OpenBotHostAdminPolicies): OpenBotHostAdminPolicies => ({
  sharedPersonality: policies.sharedPersonality,
  sharedInstructions: policies.sharedInstructions,
  timezone: policies.timezone,
  maxTurnsPerRun: policies.maxTurnsPerRun,
  turnLimit:
    policies.turnLimit !== undefined ? policies.turnLimit : (policies.maxTurnsPerRun ?? null),
  maxAgents: policies.maxAgents,
  agentTaskLimit: policies.agentTaskLimit ?? null,
  agentMemoryLimit: policies.agentMemoryLimit ?? null,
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
  agentDefaults: cloneAgentDefaults(policies.agentDefaults),
  busyMessageMode: policies.busyMessageMode ?? OPENBOT_DEFAULT_BUSY_MESSAGE_MODE,
  browserComputerSharing: { sharing: policies.browserComputerSharing?.sharing ?? false },
  browserComputerSharingByServer: { ...policies.browserComputerSharingByServer },
  claudeCompactWindow:
    policies.claudeCompactWindow !== undefined &&
    isOpenBotCompactWindowTokens(policies.claudeCompactWindow)
      ? policies.claudeCompactWindow
      : OPENBOT_DEFAULT_CLAUDE_COMPACT_WINDOW_TOKENS,
  contextCompactionSizes: sanitizeContextCompactionSizes(policies.contextCompactionSizes),
  mediaApprovalCredits: cloneMediaApprovalCredits(policies.mediaApprovalCredits),
  creditsAskMutedMembers: [...new Set(policies.creditsAskMutedMembers ?? [])],
});

const sanitizeAgentOverrides = (
  overrides: OpenBotAgentPolicyOverrides,
): OpenBotAgentPolicyOverrides => ({
  ...(overrides.allowComputerUse !== undefined
    ? { allowComputerUse: overrides.allowComputerUse }
    : {}),
  ...(overrides.allowAutomation !== undefined
    ? { allowAutomation: overrides.allowAutomation }
    : {}),
  ...(overrides.allowNewChat !== undefined ? { allowNewChat: overrides.allowNewChat } : {}),
  ...(overrides.quickAcknowledgement !== undefined
    ? { quickAcknowledgement: overrides.quickAcknowledgement }
    : {}),
  ...(overrides.busyMessageMode !== undefined
    ? { busyMessageMode: overrides.busyMessageMode }
    : {}),
  ...(overrides.allowExternalMessaging !== undefined
    ? { allowExternalMessaging: overrides.allowExternalMessaging }
    : {}),
  ...(overrides.browserProfileId !== undefined
    ? { browserProfileId: overrides.browserProfileId }
    : {}),
  ...(overrides.voiceId !== undefined ? { voiceId: overrides.voiceId } : {}),
  ...(overrides.accentColor !== undefined ? { accentColor: overrides.accentColor } : {}),
});

interface PendingMediaApprovalEntry {
  readonly agentId: string;
  readonly requestId: OpenBotApprovalRequestId;
  readonly offer: OpenBotMediaApprovalOffer;
  readonly onRespond?: (choice: OpenBotMediaApprovalChoice) => void;
}

interface PendingCreditsHoldEntry {
  readonly key: string;
  readonly agentId: string;
  readonly requestId: OpenBotApprovalRequestId;
  readonly threadId: string;
  readonly turnId: string;
  readonly call: {
    readonly kind: OpenBotCreditMediaKind;
    readonly cost: number;
  };
  balance: number | null;
  own: number | null;
  readonly wallet?: PendingCreditsHoldWallet;
  readonly onResolve?: (resolution: CreditsHoldResolution) => void;
}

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
  const pendingMediaApprovals = new Map<string, PendingMediaApprovalEntry>();
  const pendingCreditsHolds = new Map<string, PendingCreditsHoldEntry>();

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

  const snapshot = (): OpenBotAdminPoliciesSnapshot => ({
    policies: clonePolicies(policies),
    systemTimezone: resolveSystemTimezone(),
    auditCount: auditEntries.length,
    recentAudit: auditEntries.slice(-RECENT_AUDIT_SNAPSHOT_LIMIT).reverse(),
    updatedAt,
  });

  const validateAgentDefaultsPatch = (patch: OpenBotAgentDefaultsPatch): string | null => {
    if (
      patch.planStartAfterMs !== undefined &&
      !isOpenBotPlanStartAfterMs(patch.planStartAfterMs)
    ) {
      return `planStartAfterMs must be null or a whole-second value between ${OPENBOT_AGENT_DEFAULTS_LIMITS.minPlanStartAfterMs} and ${OPENBOT_AGENT_DEFAULTS_LIMITS.maxPlanStartAfterMs}.`;
    }
    if (
      patch.automationRunsPerHour !== undefined &&
      !isOpenBotAutomationRunsPerHour(patch.automationRunsPerHour)
    ) {
      return `automationRunsPerHour must be between ${OPENBOT_AGENT_DEFAULTS_LIMITS.minAutomationRunsPerHour} and ${OPENBOT_AGENT_DEFAULTS_LIMITS.maxAutomationRunsPerHour}.`;
    }
    return null;
  };

  const validateMediaApprovalCreditsPatch = (
    patch: OpenBotMediaApprovalCreditsPatch,
  ): string | null => {
    if (patch.credits !== undefined && !isValidMediaApprovalCredits(patch.credits)) {
      return `mediaApprovalCredits.credits must be between ${OPENBOT_MEDIA_APPROVAL_CREDITS_MIN} and ${OPENBOT_MEDIA_APPROVAL_CREDITS_MAX}.`;
    }
    if (
      patch.imageModel !== undefined &&
      patch.imageModel !== null &&
      !isMediaModelId(patch.imageModel)
    ) {
      return "Invalid default image model.";
    }
    if (
      patch.videoModel !== undefined &&
      patch.videoModel !== null &&
      !isMediaModelId(patch.videoModel)
    ) {
      return "Invalid default video model.";
    }
    return null;
  };

  const agentDefaults = (): OpenBotAgentDefaults => cloneAgentDefaults(policies.agentDefaults);

  const agentDefaultsOverview = (
    knownAgentIds?: readonly string[],
  ): OpenBotAgentDefaultsOverview => {
    const ids = new Set<string>();
    for (const id of knownAgentIds ?? options.listAgentIds?.() ?? []) {
      const trimmed = id.trim();
      if (trimmed.length > 0) ids.add(trimmed);
    }
    for (const id of Object.keys(policies.agentAccessMatrix)) {
      ids.add(id);
    }
    const agents: OpenBotAgentDefaultsAgentValues[] = [...ids].map((agentId) => {
      const overrides = policies.agentAccessMatrix[agentId];
      return {
        agentId,
        allowAutomation: overrides?.allowAutomation ?? null,
        allowNewChat: overrides?.allowNewChat ?? null,
        quickAcknowledgement: overrides?.quickAcknowledgement ?? null,
        busyMessageMode: overrides?.busyMessageMode ?? null,
      };
    });
    return {
      defaults: agentDefaults(),
      busyMessageMode: policies.busyMessageMode ?? OPENBOT_DEFAULT_BUSY_MESSAGE_MODE,
      agents,
    };
  };

  const planCardEnabled = (
    agentId: string,
    agentQuickAcknowledgement?: boolean | null,
  ): boolean => {
    if (typeof agentQuickAcknowledgement === "boolean") return agentQuickAcknowledgement;
    const override = policies.agentAccessMatrix[agentId]?.quickAcknowledgement;
    if (typeof override === "boolean") return override;
    return agentDefaults().quickAcknowledgement;
  };

  const getPlanCard = (
    agentId: string,
    agentQuickAcknowledgement?: boolean | null,
  ): OpenBotPlanCardSettings => ({
    quickAcknowledgement: planCardEnabled(agentId, agentQuickAcknowledgement),
  });

  const planStartAfterMs = (): number | null => agentDefaults().planStartAfterMs;

  const effectiveBusyMessageMode = (
    agentId?: string,
    agentBusyMessageMode?: OpenBotBusyMessageMode | null,
  ): OpenBotBusyMessageMode => {
    if (agentBusyMessageMode === "queue" || agentBusyMessageMode === "steer") {
      return agentBusyMessageMode;
    }
    if (agentId) {
      const override = policies.agentAccessMatrix[agentId]?.busyMessageMode;
      if (override === "queue" || override === "steer") return override;
    }
    return policies.busyMessageMode ?? OPENBOT_DEFAULT_BUSY_MESSAGE_MODE;
  };

  const agentAutomationAllowed = (
    agentId: string,
    agentAllowAutomation?: boolean | null,
  ): boolean => {
    if (typeof agentAllowAutomation === "boolean") return agentAllowAutomation;
    const override = policies.agentAccessMatrix[agentId]?.allowAutomation;
    if (typeof override === "boolean") return override;
    return agentDefaults().allowAutomation;
  };

  const agentNewChatAllowed = (agentId: string, agentAllowNewChat?: boolean | null): boolean => {
    if (typeof agentAllowNewChat === "boolean") return agentAllowNewChat;
    const override = policies.agentAccessMatrix[agentId]?.allowNewChat;
    if (typeof override === "boolean") return override;
    return agentDefaults().allowNewChat;
  };

  const effectiveAutomationRunsPerHour = (): number => agentDefaults().automationRunsPerHour;

  const effectiveCommitCoAuthor = (): boolean => agentDefaults().commitCoAuthor;

  const browserComputerSharing = (serverId?: string): OpenBotBrowserComputerSharing => {
    const trimmed = serverId?.trim();
    if (trimmed && trimmed.length > 0) {
      const perServer = policies.browserComputerSharingByServer?.[trimmed];
      if (typeof perServer === "boolean") {
        return { sharing: perServer };
      }
    }
    return { sharing: policies.browserComputerSharing?.sharing ?? false };
  };

  const browserComputerSharingServerIds = (): readonly string[] =>
    Object.entries(policies.browserComputerSharingByServer ?? {})
      .filter(([, sharing]) => sharing)
      .map(([serverId]) => serverId);

  const claudeCompactWindow = (): number | null =>
    policies.claudeCompactWindow !== undefined
      ? policies.claudeCompactWindow
      : OPENBOT_DEFAULT_CLAUDE_COMPACT_WINDOW_TOKENS;

  const openBotContextCompactionSize = (provider: string): number | null => {
    if (provider === "claude" || !isContextCompactionSizeProvider(provider)) return null;
    const saved = policies.contextCompactionSizes?.[provider];
    return saved === undefined ? OPENBOT_DEFAULT_CONTEXT_COMPACTION_SIZE : saved;
  };

  const compactionSize = (provider: string): number | null => {
    if (provider === "claude") return claudeCompactWindow();
    return openBotContextCompactionSize(provider);
  };

  const contextCompactionSizes = (): OpenBotContextCompactionSizes => ({
    sizes: OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS.map((provider) => ({
      provider,
      tokens: compactionSize(provider),
    })),
  });

  const transferredContextCompactionSizes = (): readonly OpenBotContextCompactionSize[] => {
    const saved = policies.contextCompactionSizes ?? {};
    const sizes = OPENBOT_CONTEXT_COMPACTION_SIZE_PROVIDERS.flatMap(
      (provider): OpenBotContextCompactionSize[] => {
        const tokens = saved[provider];
        return provider === "claude" || tokens === undefined ? [] : [{ provider, tokens }];
      },
    );
    const claudeTokens = claudeCompactWindow();
    return claudeTokens === OPENBOT_DEFAULT_CLAUDE_COMPACT_WINDOW_TOKENS
      ? sizes
      : [...sizes, { provider: "claude", tokens: claudeTokens }];
  };

  const mediaApprovalCredits = (): OpenBotMediaApprovalCreditsSetting =>
    cloneMediaApprovalCredits(policies.mediaApprovalCredits);

  const creditsAskMuted = (person?: OpenBotCreditAsksPerson | null): boolean => {
    if (!person || person.canAdminister) {
      return !mediaApprovalCredits().askWhenBlocked;
    }
    return (policies.creditsAskMutedMembers ?? []).includes(person.id);
  };

  const creditsAsksMutedForAll = (personIds: readonly string[]): boolean => {
    if (personIds.length === 0) return false;
    const muted = new Set(policies.creditsAskMutedMembers ?? []);
    return personIds.every((id) => muted.has(id));
  };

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
        if (
          patch.turnLimit !== undefined &&
          patch.turnLimit !== null &&
          patch.turnLimit !== "unlimited"
        ) {
          if (
            !Number.isInteger(patch.turnLimit) ||
            patch.turnLimit < 1 ||
            patch.turnLimit > OPENBOT_ADMIN_POLICY_LIMITS.maxTurnsPerRun
          ) {
            return yield* refused(
              `turnLimit must be "unlimited" or between 1 and ${OPENBOT_ADMIN_POLICY_LIMITS.maxTurnsPerRun}.`,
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
        if (patch.agentTaskLimit !== undefined && patch.agentTaskLimit !== null) {
          if (
            !Number.isInteger(patch.agentTaskLimit) ||
            patch.agentTaskLimit < 1 ||
            patch.agentTaskLimit > OPENBOT_ADMIN_POLICY_LIMITS.maxAgentTaskLimit
          ) {
            return yield* refused(
              `agentTaskLimit must be between 1 and ${OPENBOT_ADMIN_POLICY_LIMITS.maxAgentTaskLimit}.`,
            );
          }
        }
        if (patch.agentMemoryLimit !== undefined && patch.agentMemoryLimit !== null) {
          if (
            !(OPENBOT_AGENT_MEMORY_LIMITS as readonly number[]).includes(patch.agentMemoryLimit)
          ) {
            return yield* refused(
              `agentMemoryLimit must be one of ${OPENBOT_AGENT_MEMORY_LIMITS.join(", ")}.`,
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
        if (patch.agentDefaults !== undefined) {
          const error = validateAgentDefaultsPatch(patch.agentDefaults);
          if (error) return yield* refused(error);
        }
        if (
          patch.claudeCompactWindow !== undefined &&
          !isOpenBotCompactWindowTokens(patch.claudeCompactWindow)
        ) {
          return yield* refused("Invalid Claude compaction size.");
        }
        if (patch.mediaApprovalCredits !== undefined) {
          const error = validateMediaApprovalCreditsPatch(patch.mediaApprovalCredits);
          if (error) return yield* refused(error);
        }

        const changedFields: string[] = [];
        const next: OpenBotHostAdminPolicies = clonePolicies(policies);
        const previousDefaults = cloneAgentDefaults(next.agentDefaults);
        const resolvedTurnLimit =
          patch.turnLimit !== undefined
            ? patch.turnLimit
            : patch.maxTurnsPerRun !== undefined
              ? patch.maxTurnsPerRun
              : (next.turnLimit ?? next.maxTurnsPerRun ?? null);
        const resolvedMaxTurnsPerRun = resolvedTurnLimit === "unlimited" ? null : resolvedTurnLimit;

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
        if (resolvedMaxTurnsPerRun !== next.maxTurnsPerRun) {
          changedFields.push("maxTurnsPerRun");
        }
        if (resolvedTurnLimit !== (next.turnLimit ?? next.maxTurnsPerRun ?? null)) {
          changedFields.push("turnLimit");
        }
        if (patch.maxAgents !== undefined && patch.maxAgents !== next.maxAgents) {
          changedFields.push("maxAgents");
        }
        if (
          patch.agentTaskLimit !== undefined &&
          patch.agentTaskLimit !== (next.agentTaskLimit ?? null)
        ) {
          changedFields.push("agentTaskLimit");
        }
        if (
          patch.agentMemoryLimit !== undefined &&
          patch.agentMemoryLimit !== (next.agentMemoryLimit ?? null)
        ) {
          changedFields.push("agentMemoryLimit");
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

        const nextAgentDefaults: OpenBotAgentDefaults = patch.agentDefaults
          ? {
              allowAutomation:
                patch.agentDefaults.allowAutomation ?? previousDefaults.allowAutomation,
              allowNewChat: patch.agentDefaults.allowNewChat ?? previousDefaults.allowNewChat,
              quickAcknowledgement:
                patch.agentDefaults.quickAcknowledgement ?? previousDefaults.quickAcknowledgement,
              planStartAfterMs:
                patch.agentDefaults.planStartAfterMs !== undefined
                  ? patch.agentDefaults.planStartAfterMs
                  : previousDefaults.planStartAfterMs,
              automationRunsPerHour:
                patch.agentDefaults.automationRunsPerHour ?? previousDefaults.automationRunsPerHour,
              commitCoAuthor: patch.agentDefaults.commitCoAuthor ?? previousDefaults.commitCoAuthor,
            }
          : previousDefaults;
        const agentDefaultsChanged = !sameAgentDefaults(nextAgentDefaults, previousDefaults);
        if (agentDefaultsChanged) {
          changedFields.push("agentDefaults");
        }

        const nextBusyMessageMode =
          patch.busyMessageMode ??
          patch.agentDefaults?.busyMessageMode ??
          next.busyMessageMode ??
          OPENBOT_DEFAULT_BUSY_MESSAGE_MODE;
        if (nextBusyMessageMode !== (next.busyMessageMode ?? OPENBOT_DEFAULT_BUSY_MESSAGE_MODE)) {
          changedFields.push("busyMessageMode");
        }

        const nextBrowserSharing =
          patch.browserComputerSharing !== undefined
            ? { sharing: patch.browserComputerSharing.sharing }
            : { sharing: next.browserComputerSharing?.sharing ?? false };
        if (nextBrowserSharing.sharing !== (next.browserComputerSharing?.sharing ?? false)) {
          changedFields.push("browserComputerSharing");
        }

        const nextClaudeWindow =
          patch.claudeCompactWindow !== undefined
            ? patch.claudeCompactWindow
            : (next.claudeCompactWindow ?? OPENBOT_DEFAULT_CLAUDE_COMPACT_WINDOW_TOKENS);
        const compactionChanged = nextClaudeWindow !== next.claudeCompactWindow;
        if (compactionChanged) {
          changedFields.push("claudeCompactWindow");
        }

        const currentMedia = cloneMediaApprovalCredits(next.mediaApprovalCredits);
        const nextMedia: OpenBotMediaApprovalCreditsSetting = patch.mediaApprovalCredits
          ? {
              agents: patch.mediaApprovalCredits.agents ?? currentMedia.agents,
              askWhenBlocked:
                patch.mediaApprovalCredits.askWhenBlocked ?? currentMedia.askWhenBlocked,
              credits: patch.mediaApprovalCredits.credits ?? currentMedia.credits,
              imageModel:
                patch.mediaApprovalCredits.imageModel !== undefined
                  ? patch.mediaApprovalCredits.imageModel
                  : currentMedia.imageModel,
              videoModel:
                patch.mediaApprovalCredits.videoModel !== undefined
                  ? patch.mediaApprovalCredits.videoModel
                  : currentMedia.videoModel,
            }
          : currentMedia;
        if (!sameMediaApprovalCredits(nextMedia, currentMedia)) {
          changedFields.push("mediaApprovalCredits");
        }

        const merged: OpenBotHostAdminPolicies = {
          sharedPersonality: patch.sharedPersonality ?? next.sharedPersonality,
          sharedInstructions: patch.sharedInstructions ?? next.sharedInstructions,
          timezone: patch.timezone !== undefined ? patch.timezone : next.timezone,
          maxTurnsPerRun: resolvedMaxTurnsPerRun,
          turnLimit: resolvedTurnLimit,
          maxAgents: patch.maxAgents !== undefined ? patch.maxAgents : next.maxAgents,
          agentTaskLimit:
            patch.agentTaskLimit !== undefined
              ? patch.agentTaskLimit
              : (next.agentTaskLimit ?? null),
          agentMemoryLimit:
            patch.agentMemoryLimit !== undefined
              ? patch.agentMemoryLimit
              : (next.agentMemoryLimit ?? null),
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
          agentDefaults: nextAgentDefaults,
          busyMessageMode: nextBusyMessageMode,
          browserComputerSharing: nextBrowserSharing,
          browserComputerSharingByServer: { ...next.browserComputerSharingByServer },
          claudeCompactWindow: nextClaudeWindow,
          contextCompactionSizes: { ...next.contextCompactionSizes },
          mediaApprovalCredits: nextMedia,
          creditsAskMutedMembers: [...(next.creditsAskMutedMembers ?? [])],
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
        if (agentDefaultsChanged) {
          options.onAgentDefaultsChanged?.(previousDefaults);
        }
        if (compactionChanged) {
          options.onCompactionSizeChanged?.();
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

  const updatePlanCard = Effect.fn("OpenBot.adminPoliciesUpdatePlanCard")(function* (
    agentId: string,
    quickAcknowledgement: boolean,
    actor = "owner",
  ) {
    return yield* policyLock.withPermit(
      Effect.gen(function* () {
        const trimmedAgentId = agentId.trim();
        if (trimmedAgentId.length === 0) {
          return yield* refused("Agent id is required.");
        }
        const next = clonePolicies(policies);
        const existing = next.agentAccessMatrix[trimmedAgentId] ?? {};
        const nextMatrix: Record<string, OpenBotAgentPolicyOverrides> = {
          ...next.agentAccessMatrix,
          [trimmedAgentId]: sanitizeAgentOverrides({
            ...existing,
            quickAcknowledgement,
          }),
        };
        yield* persistPolicies({ ...next, agentAccessMatrix: nextMatrix }, nowIso());
        yield* appendAudit({
          actor,
          action: "agent.plan-card.update",
          target: `agent:${trimmedAgentId}`,
          summary: `Set plan card quickAcknowledgement=${String(quickAcknowledgement)} for agent ${trimmedAgentId}`,
          outcome: "succeeded",
        });
        options.changed?.();
        return getPlanCard(trimmedAgentId);
      }),
    );
  });

  const setBrowserComputerSharing = Effect.fn("OpenBot.adminPoliciesSetBrowserComputerSharing")(
    function* (sharing: boolean, serverId?: string, actor = "owner") {
      return yield* policyLock.withPermit(
        Effect.gen(function* () {
          const trimmedServerId = serverId?.trim() || null;
          const next = clonePolicies(policies);
          const updated: OpenBotHostAdminPolicies =
            trimmedServerId !== null
              ? {
                  ...next,
                  browserComputerSharingByServer: {
                    ...next.browserComputerSharingByServer,
                    [trimmedServerId]: sharing,
                  },
                }
              : { ...next, browserComputerSharing: { sharing } };
          yield* persistPolicies(updated, nowIso());
          yield* appendAudit({
            actor,
            action: "browser.computer-sharing.update",
            target: trimmedServerId ?? "host",
            summary: `Set browser computer sharing=${String(sharing)}${trimmedServerId ? ` for server ${trimmedServerId}` : ""}`,
            outcome: "succeeded",
          });
          options.changed?.();
          return { sharing, serverId: trimmedServerId };
        }),
      );
    },
  );

  const updateAgentDefaults = Effect.fn("OpenBot.adminPoliciesUpdateAgentDefaults")(function* (
    patch: OpenBotAgentDefaultsPatch,
    actor = "owner",
  ) {
    return yield* policyLock.withPermit(
      Effect.gen(function* () {
        const error = validateAgentDefaultsPatch(patch);
        if (error) return yield* refused(error);

        const next = clonePolicies(policies);
        const previous = cloneAgentDefaults(next.agentDefaults);
        const nextDefaults: OpenBotAgentDefaults = {
          allowAutomation: patch.allowAutomation ?? previous.allowAutomation,
          allowNewChat: patch.allowNewChat ?? previous.allowNewChat,
          quickAcknowledgement: patch.quickAcknowledgement ?? previous.quickAcknowledgement,
          planStartAfterMs:
            patch.planStartAfterMs !== undefined
              ? patch.planStartAfterMs
              : previous.planStartAfterMs,
          automationRunsPerHour: patch.automationRunsPerHour ?? previous.automationRunsPerHour,
          commitCoAuthor: patch.commitCoAuthor ?? previous.commitCoAuthor,
        };
        const currentMode = next.busyMessageMode ?? OPENBOT_DEFAULT_BUSY_MESSAGE_MODE;
        const nextMode = patch.busyMessageMode ?? currentMode;
        const defaultsChanged = !sameAgentDefaults(nextDefaults, previous);
        const modeChanged = nextMode !== currentMode;

        if (!defaultsChanged && !modeChanged) {
          return agentDefaultsOverview();
        }

        yield* persistPolicies(
          { ...next, agentDefaults: nextDefaults, busyMessageMode: nextMode },
          nowIso(),
        );
        yield* appendAudit({
          actor,
          action: "agent-defaults.update",
          target: "host",
          summary: `Updated agent defaults${modeChanged ? ` (busyMessageMode=${nextMode})` : ""}`,
          outcome: "succeeded",
        });
        options.onAgentDefaultsChanged?.(previous);
        options.changed?.();
        return agentDefaultsOverview();
      }),
    );
  });

  const setAgentDefaultChoice = Effect.fn("OpenBot.adminPoliciesSetAgentDefaultChoice")(function* (
    input: {
      readonly agentIds: readonly string[];
      readonly setting: OpenBotAgentDefaultSetting;
      readonly choice: OpenBotAgentDefaultChoice;
    },
    actor = "owner",
  ) {
    return yield* policyLock.withPermit(
      Effect.gen(function* () {
        if (input.agentIds.length > OPENBOT_AGENT_DEFAULTS_LIMITS.maxAgents) {
          return yield* refused(
            `At most ${OPENBOT_AGENT_DEFAULTS_LIMITS.maxAgents} agents can be updated at once.`,
          );
        }
        const normalizedIds: string[] = [];
        for (const rawId of input.agentIds) {
          const trimmed = rawId.trim();
          if (trimmed.length === 0) {
            return yield* refused("Agent id is required.");
          }
          normalizedIds.push(trimmed);
        }
        const next = clonePolicies(policies);
        const patchValues = openBotAgentDefaultChoiceValues(input.setting, input.choice);
        const nextMatrix: Record<string, OpenBotAgentPolicyOverrides> = {
          ...next.agentAccessMatrix,
        };
        for (const agentId of normalizedIds) {
          const existing = { ...nextMatrix[agentId] };
          if (patchValues.allowAutomation !== undefined) {
            if (patchValues.allowAutomation === null) {
              delete existing.allowAutomation;
            } else {
              existing.allowAutomation = patchValues.allowAutomation;
            }
          }
          if (patchValues.allowNewChat !== undefined) {
            if (patchValues.allowNewChat === null) {
              delete existing.allowNewChat;
            } else {
              existing.allowNewChat = patchValues.allowNewChat;
            }
          }
          if (patchValues.quickAcknowledgement !== undefined) {
            if (patchValues.quickAcknowledgement === null) {
              delete existing.quickAcknowledgement;
            } else {
              existing.quickAcknowledgement = patchValues.quickAcknowledgement;
            }
          }
          if (patchValues.busyMessageMode !== undefined) {
            if (patchValues.busyMessageMode === null) {
              delete existing.busyMessageMode;
            } else {
              existing.busyMessageMode = patchValues.busyMessageMode;
            }
          }
          const cleaned = sanitizeAgentOverrides(existing);
          if (Object.keys(cleaned).length === 0) {
            delete nextMatrix[agentId];
          } else {
            nextMatrix[agentId] = cleaned;
          }
        }
        yield* persistPolicies({ ...next, agentAccessMatrix: nextMatrix }, nowIso());
        yield* appendAudit({
          actor,
          action: "agent-defaults.set-choice",
          target: normalizedIds.length === 1 ? `agent:${normalizedIds[0]}` : "agents",
          summary: `Set ${input.setting}=${input.choice} for ${normalizedIds.length} agent(s)`,
          outcome: "succeeded",
        });
        options.changed?.();
        return agentDefaultsOverview();
      }),
    );
  });

  const setClaudeCompactWindow = Effect.fn("OpenBot.adminPoliciesSetClaudeCompactWindow")(
    function* (tokens: number | null, actor = "owner") {
      return yield* policyLock.withPermit(
        Effect.gen(function* () {
          if (!isOpenBotCompactWindowTokens(tokens)) {
            return yield* refused("Invalid Claude compaction size.");
          }
          const before = claudeCompactWindow();
          const next = clonePolicies(policies);
          yield* persistPolicies({ ...next, claudeCompactWindow: tokens }, nowIso());
          if (before !== tokens) {
            yield* appendAudit({
              actor,
              action: "compaction.claude-window.set",
              target: "claude",
              summary: `Set Claude compaction window to ${tokens === null ? "off" : String(tokens)}`,
              outcome: "succeeded",
            });
            options.onCompactionSizeChanged?.();
            options.changed?.();
          }
          return { tokens: claudeCompactWindow() } satisfies OpenBotClaudeCompactWindowSetting;
        }),
      );
    },
  );

  const setContextCompactionSize = Effect.fn("OpenBot.adminPoliciesSetContextCompactionSize")(
    function* (
      provider: OpenBotContextCompactionSizeProvider,
      tokens: number | null,
      actor = "owner",
    ) {
      if (!isOpenBotCompactWindowTokens(tokens)) {
        return yield* refused("Invalid context compaction size.");
      }
      if (provider === "claude") {
        yield* setClaudeCompactWindow(tokens, actor);
        return contextCompactionSizes();
      }
      return yield* policyLock.withPermit(
        Effect.gen(function* () {
          const before = compactionSize(provider);
          const next = clonePolicies(policies);
          yield* persistPolicies(
            {
              ...next,
              contextCompactionSizes: {
                ...next.contextCompactionSizes,
                [provider]: tokens,
              },
            },
            nowIso(),
          );
          if (before !== tokens) {
            yield* appendAudit({
              actor,
              action: "compaction.size.set",
              target: provider,
              summary: `Set ${provider} context compaction size to ${tokens === null ? "off" : String(tokens)}`,
              outcome: "succeeded",
            });
            options.onCompactionSizeChanged?.();
            options.changed?.();
          }
          return contextCompactionSizes();
        }),
      );
    },
  );

  const updateMediaApprovalCredits = Effect.fn("OpenBot.adminPoliciesUpdateMediaApprovalCredits")(
    function* (patch: OpenBotMediaApprovalCreditsPatch, actor = "owner") {
      return yield* policyLock.withPermit(
        Effect.gen(function* () {
          const error = validateMediaApprovalCreditsPatch(patch);
          if (error) return yield* refused(error);
          const next = clonePolicies(policies);
          const current = cloneMediaApprovalCredits(next.mediaApprovalCredits);
          const updated: OpenBotMediaApprovalCreditsSetting = {
            agents: patch.agents ?? current.agents,
            askWhenBlocked: patch.askWhenBlocked ?? current.askWhenBlocked,
            credits: patch.credits ?? current.credits,
            imageModel: patch.imageModel !== undefined ? patch.imageModel : current.imageModel,
            videoModel: patch.videoModel !== undefined ? patch.videoModel : current.videoModel,
          };
          yield* persistPolicies({ ...next, mediaApprovalCredits: updated }, nowIso());
          yield* appendAudit({
            actor,
            action: "media-approval-credits.update",
            target: "host",
            summary: `Updated media approval credits (agents=${String(updated.agents)}, askWhenBlocked=${String(updated.askWhenBlocked)}, credits=${updated.credits})`,
            outcome: "succeeded",
          });
          options.changed?.();
          return mediaApprovalCredits();
        }),
      );
    },
  );

  const setCreditsAskMuted = Effect.fn("OpenBot.adminPoliciesSetCreditsAskMuted")(function* (
    muted: boolean,
    person?: OpenBotCreditAsksPerson | null,
    actor = "owner",
  ) {
    if (!person || person.canAdminister) {
      yield* updateMediaApprovalCredits({ askWhenBlocked: !muted }, actor);
      return { muted };
    }
    return yield* policyLock.withPermit(
      Effect.gen(function* () {
        const memberId = person.id.trim();
        if (memberId.length === 0) {
          return yield* refused("Member id is required.");
        }
        const next = clonePolicies(policies);
        const others = (next.creditsAskMutedMembers ?? []).filter((id) => id !== memberId);
        const nextMembers = muted ? [...others, memberId] : others;
        yield* persistPolicies({ ...next, creditsAskMutedMembers: nextMembers }, nowIso());
        yield* appendAudit({
          actor,
          action: "credits-ask.set-muted",
          target: `member:${memberId}`,
          summary: `${muted ? "Muted" : "Unmuted"} credits ask prompts for ${memberId}`,
          outcome: "succeeded",
        });
        options.changed?.();
        return { muted };
      }),
    );
  });

  const enableMediaAgents = Effect.fn("OpenBot.adminPoliciesEnableMediaAgents")(function* (
    actor = "owner",
  ) {
    yield* updateMediaApprovalCredits({ agents: true }, actor);
  });

  const registerPendingMediaApproval = (entry: PendingMediaApprovalRegistration): (() => void) => {
    const key = approvalKey(entry.agentId, entry.requestId);
    const stored: PendingMediaApprovalEntry = {
      agentId: entry.agentId,
      requestId: entry.requestId,
      offer: structuredClone(entry.offer),
      ...(entry.onRespond ? { onRespond: entry.onRespond } : {}),
    };
    pendingMediaApprovals.set(key, stored);
    return () => {
      if (pendingMediaApprovals.get(key) === stored) {
        pendingMediaApprovals.delete(key);
      }
    };
  };

  const registerPendingCreditsHold = (entry: PendingCreditsHoldRegistration): (() => void) => {
    const key = approvalKey(entry.agentId, entry.requestId);
    const stored: PendingCreditsHoldEntry = {
      key,
      agentId: entry.agentId,
      requestId: entry.requestId,
      threadId: entry.threadId,
      turnId: entry.turnId,
      call: { kind: entry.call.kind, cost: entry.call.cost },
      balance: entry.balance,
      own: entry.own,
      ...(entry.wallet ? { wallet: entry.wallet } : {}),
      ...(entry.onResolve ? { onResolve: entry.onResolve } : {}),
    };
    pendingCreditsHolds.set(key, stored);
    return () => {
      if (pendingCreditsHolds.get(key) === stored) {
        pendingCreditsHolds.delete(key);
      }
    };
  };

  const creditsHoldGroup = (entry: PendingCreditsHoldEntry): PendingCreditsHoldEntry[] =>
    [...pendingCreditsHolds.values()].filter(
      (other) =>
        other.agentId === entry.agentId &&
        other.threadId === entry.threadId &&
        other.turnId === entry.turnId,
    );

  const isAgentsAllowedForHold = (entry: PendingCreditsHoldEntry): boolean =>
    entry.wallet?.agentsAllowed ? entry.wallet.agentsAllowed() : mediaApprovalCredits().agents;

  const creditsHoldSummary = (
    entry: PendingCreditsHoldEntry,
    canEnable: boolean,
    owner: boolean,
  ): OpenBotCreditsHold => {
    const group = creditsHoldGroup(entry);
    const reason = isAgentsAllowedForHold(entry) ? "balance" : "agentsOff";
    const cost = creditsSum(group.map((other) => other.call.cost));
    const own =
      owner && reason === "balance" && entry.own !== null && entry.own >= cost ? entry.own : null;
    return {
      reason,
      images: group.filter((other) => other.call.kind === "image").length,
      videos: group.filter((other) => other.call.kind === "video").length,
      cost,
      balance: entry.balance,
      canEnable,
      ...(own === null ? {} : { own }),
    };
  };

  const resolveCreditsHoldGroup = (
    group: readonly PendingCreditsHoldEntry[],
    resolution: CreditsHoldResolution,
  ): void => {
    for (const entry of group) {
      if (pendingCreditsHolds.get(entry.key) !== entry) continue;
      pendingCreditsHolds.delete(entry.key);
      entry.onResolve?.(resolution);
    }
    options.changed?.();
  };

  const pendingMediaApproval = (
    agentId: string,
    requestId: OpenBotApprovalRequestId,
    canSetDefault?: boolean,
  ): OpenBotMediaApprovalOffer | null => {
    const pending = pendingMediaApprovals.get(approvalKey(agentId, requestId));
    if (!pending) return null;
    const offer = structuredClone(pending.offer);
    return canSetDefault === undefined ? offer : { ...offer, canSetDefault };
  };

  const pendingCreditsHold = (
    agentId: string,
    requestId: OpenBotApprovalRequestId,
    holdOptions?: { readonly canEnable?: boolean; readonly owner?: boolean },
  ): OpenBotCreditsHold | null => {
    const pending = pendingCreditsHolds.get(approvalKey(agentId, requestId));
    if (!pending) return null;
    return creditsHoldSummary(pending, holdOptions?.canEnable ?? true, holdOptions?.owner ?? true);
  };

  const readMediaApproval = (
    agentId: string,
    requestId: OpenBotApprovalRequestId,
    readOptions?: { readonly canAdminister?: boolean; readonly owner?: boolean },
  ): OpenBotMediaApprovalRead => ({
    media: pendingMediaApproval(agentId, requestId, readOptions?.canAdminister),
    hold: pendingCreditsHold(agentId, requestId, {
      canEnable: readOptions?.canAdminister ?? true,
      owner: readOptions?.owner ?? true,
    }),
  });

  const respondToMediaApproval = Effect.fn("OpenBot.adminPoliciesRespondToMediaApproval")(
    function* (
      input: {
        readonly agentId: string;
        readonly requestId: OpenBotApprovalRequestId;
        readonly choice: OpenBotMediaApprovalChoice;
      },
      actor = "owner",
    ) {
      const key = approvalKey(input.agentId, input.requestId);
      const pending = pendingMediaApprovals.get(key);
      if (!pending) {
        return yield* refused("Approval request is no longer active.");
      }
      if (!isMediaModelId(input.choice.model)) {
        return yield* refused("Invalid media model.");
      }
      if (input.choice.aspect !== null && !isMediaSpecValue(input.choice.aspect)) {
        return yield* refused("Invalid media aspect.");
      }
      if (input.choice.resolution !== null && !isMediaSpecValue(input.choice.resolution)) {
        return yield* refused("Invalid media resolution.");
      }
      if (
        input.choice.duration !== null &&
        (!Number.isSafeInteger(input.choice.duration) ||
          input.choice.duration < 1 ||
          input.choice.duration > OPENBOT_MEDIA_APPROVAL_LIMITS.maxDurationSeconds)
      ) {
        return yield* refused("Invalid media duration.");
      }
      if (!pending.offer.models.some((model) => model.id === input.choice.model)) {
        return yield* refused("Selected media model is not available for this approval.");
      }
      pendingMediaApprovals.delete(key);
      const choice: OpenBotMediaApprovalChoice = {
        model: input.choice.model,
        aspect: input.choice.aspect,
        resolution: input.choice.resolution,
        duration: input.choice.duration,
        audio: input.choice.audio,
      };
      pending.onRespond?.(choice);
      yield* appendAudit({
        actor,
        action: "media-approval.respond",
        target: `agent:${input.agentId}`,
        summary: `Responded to media approval ${String(input.requestId)} with model ${choice.model}`,
        outcome: "succeeded",
      });
      options.changed?.();
      return choice;
    },
  );

  const respondToCreditsHold = Effect.fn("OpenBot.adminPoliciesRespondToCreditsHold")(function* (
    input: {
      readonly agentId: string;
      readonly requestId: OpenBotApprovalRequestId;
      readonly action: OpenBotCreditsHoldAction;
      readonly person?: OpenBotCreditAsksPerson | null;
      readonly owner?: boolean;
      readonly automatic?: boolean;
    },
    actor = "owner",
  ) {
    const key = approvalKey(input.agentId, input.requestId);
    const pending = pendingCreditsHolds.get(key);
    if (!pending) {
      return yield* refused("Approval request is no longer active.");
    }
    const canEnable = input.person ? input.person.canAdminister : true;
    const owner = input.owner ?? (input.person ? input.person.canAdminister : true);
    if (input.action === "enable" && !canEnable) {
      return yield* refused("Only administrators can enable agent credits.");
    }
    if (input.action === "own" && !owner) {
      return yield* refused("Only the host owner can pay with personal credits.");
    }
    if (input.action === "skip" || input.action === "mute") {
      if (input.action === "mute") {
        yield* setCreditsAskMuted(true, input.person ?? null, actor);
      }
      resolveCreditsHoldGroup(creditsHoldGroup(pending), {
        action: input.action,
        ...(input.automatic ? { automatic: true } : {}),
        ...(input.person !== undefined ? { person: input.person } : {}),
      });
      yield* appendAudit({
        actor,
        action: "credits-hold.respond",
        target: `agent:${input.agentId}`,
        summary: `Responded to credits hold ${String(input.requestId)} with ${input.action}`,
        outcome: "succeeded",
      });
      return null;
    }
    if (input.action === "enable" && !isAgentsAllowedForHold(pending)) {
      if (pending.wallet?.enableAgents) {
        yield* pending.wallet.enableAgents();
      } else {
        yield* enableMediaAgents(actor);
      }
    }
    if (!isAgentsAllowedForHold(pending)) {
      return creditsHoldSummary(pending, canEnable, owner);
    }
    const group = creditsHoldGroup(pending);
    const cost = creditsSum(group.map((other) => other.call.cost));
    const paying = input.action === "own" ? "own" : "balance";
    const walletCheck = paying === "own" ? pending.wallet?.own : pending.wallet?.balance;
    const balance = walletCheck ? yield* walletCheck() : pending[paying];
    if ((paying === "own" && balance === null) || (balance !== null && balance < cost)) {
      for (const other of group) {
        other[paying] = balance;
      }
      return creditsHoldSummary(pending, canEnable, owner);
    }
    resolveCreditsHoldGroup(group, {
      action: "continue",
      ...(input.action === "enable" ? { enabled: true } : {}),
      ...(paying === "own" ? { own: true } : {}),
      ...(input.automatic ? { automatic: true } : {}),
      ...(input.person !== undefined ? { person: input.person } : {}),
    });
    yield* appendAudit({
      actor,
      action: "credits-hold.respond",
      target: `agent:${input.agentId}`,
      summary: `Resolved credits hold ${String(input.requestId)} with ${input.action}`,
      outcome: "succeeded",
    });
    return null;
  });

  const recheckCreditsHolds = Effect.fn("OpenBot.adminPoliciesRecheckCreditsHolds")(function* () {
    const seen = new Set<string>();
    const snapshotHolds = Array.from(pendingCreditsHolds.values());
    for (const pending of snapshotHolds) {
      const groupKey = `${pending.agentId}\u0000${pending.threadId}\u0000${pending.turnId}`;
      if (seen.has(groupKey)) continue;
      seen.add(groupKey);
      yield* respondToCreditsHold(
        {
          agentId: pending.agentId,
          requestId: pending.requestId,
          action: "continue",
          automatic: true,
        },
        "system",
      ).pipe(Effect.ignore);
    }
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

  const effectiveMaxAgents = (): number =>
    policies.maxAgents ?? OPENBOT_ADMIN_POLICY_LIMITS.defaultMaxAgents;

  const effectiveAgentTaskLimit = (): number =>
    policies.agentTaskLimit ?? OPENBOT_ADMIN_POLICY_LIMITS.defaultAgentTaskLimit;

  const effectiveAgentMemoryLimit = (): OpenBotAgentMemoryLimit =>
    policies.agentMemoryLimit ?? OPENBOT_ADMIN_POLICY_LIMITS.defaultAgentMemoryLimit;

  const effectiveMaxTurnsPerRun = (): number | null => {
    if (policies.turnLimit === "unlimited") return null;
    if (typeof policies.turnLimit === "number") return policies.turnLimit;
    return policies.maxTurnsPerRun;
  };

  const effectiveNotificationRule = (scopeKey: string): OpenBotNotificationRule => {
    const exception = policies.notificationExceptions[scopeKey];
    return exception ? { ...exception } : { ...policies.notificationDefaults };
  };

  const agentOverrides = (agentId: string): OpenBotAgentPolicyOverrides => {
    const entry = policies.agentAccessMatrix[agentId];
    return entry ? { ...entry } : {};
  };

  const resolvePerson = (
    memberId?: string,
    canAdminister?: boolean,
  ): OpenBotCreditAsksPerson | null => {
    if (!memberId) {
      return canAdminister === false ? { id: "", canAdminister: false } : null;
    }
    return { id: memberId, canAdminister: canAdminister ?? true };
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
      case "usageLimitStatus":
      case "resetUsageLimit": {
        return yield* refused("Usage limit status actions must be handled by the runtime host.");
      }
      case "getPlanCard": {
        const setting = getPlanCard(input.agentId);
        return {
          _tag: "planCard",
          agentId: input.agentId,
          quickAcknowledgement: setting.quickAcknowledgement,
        };
      }
      case "updatePlanCard": {
        const setting = yield* updatePlanCard(
          input.agentId,
          input.quickAcknowledgement,
          input.actor,
        );
        return {
          _tag: "planCard",
          agentId: input.agentId,
          quickAcknowledgement: setting.quickAcknowledgement,
        };
      }
      case "getBrowserComputerSharing": {
        const state = browserComputerSharing(input.serverId);
        return {
          _tag: "browserComputerSharing",
          sharing: state.sharing,
          serverId: input.serverId?.trim() || null,
        };
      }
      case "setBrowserComputerSharing": {
        const state = yield* setBrowserComputerSharing(input.sharing, input.serverId, input.actor);
        return {
          _tag: "browserComputerSharing",
          sharing: state.sharing,
          serverId: state.serverId,
        };
      }
      case "getAgentDefaults": {
        return { _tag: "agentDefaults", overview: agentDefaultsOverview() };
      }
      case "updateAgentDefaults": {
        const overview = yield* updateAgentDefaults(input.patch, input.actor);
        return { _tag: "agentDefaults", overview };
      }
      case "setAgentDefaultChoice": {
        const overview = yield* setAgentDefaultChoice(
          { agentIds: input.agentIds, setting: input.setting, choice: input.choice },
          input.actor,
        );
        return { _tag: "agentDefaults", overview };
      }
      case "getClaudeCompactWindow": {
        return { _tag: "claudeCompactWindow", tokens: claudeCompactWindow() };
      }
      case "setClaudeCompactWindow": {
        const setting = yield* setClaudeCompactWindow(input.tokens, input.actor);
        return { _tag: "claudeCompactWindow", tokens: setting.tokens };
      }
      case "getContextCompactionSizes": {
        return { _tag: "contextCompactionSizes", sizes: contextCompactionSizes().sizes };
      }
      case "setContextCompactionSize": {
        const result = yield* setContextCompactionSize(input.provider, input.tokens, input.actor);
        return { _tag: "contextCompactionSizes", sizes: result.sizes };
      }
      case "getMediaApprovalCredits": {
        return { _tag: "mediaApprovalCredits", settings: mediaApprovalCredits() };
      }
      case "updateMediaApprovalCredits": {
        const settings = yield* updateMediaApprovalCredits(input.patch, input.actor);
        return { _tag: "mediaApprovalCredits", settings };
      }
      case "readCreditsAskMuted": {
        const person = resolvePerson(input.memberId, input.canAdminister);
        return { _tag: "creditsAskMuted", muted: creditsAskMuted(person) };
      }
      case "setCreditsAskMuted": {
        const person = resolvePerson(input.memberId, input.canAdminister);
        const result = yield* setCreditsAskMuted(input.muted, person, input.actor);
        return { _tag: "creditsAskMuted", muted: result.muted };
      }
      case "readMediaApproval": {
        const read = readMediaApproval(input.agentId, input.requestId, {
          ...(input.canAdminister !== undefined ? { canAdminister: input.canAdminister } : {}),
          ...(input.owner !== undefined ? { owner: input.owner } : {}),
        });
        return { _tag: "mediaApproval", media: read.media, hold: read.hold };
      }
      case "respondToMediaApproval": {
        const choice = yield* respondToMediaApproval(
          { agentId: input.agentId, requestId: input.requestId, choice: input.choice },
          input.actor,
        );
        return {
          _tag: "mediaApprovalResponded",
          agentId: input.agentId,
          requestId: input.requestId,
          choice,
        };
      }
      case "respondToCreditsHold": {
        const person = resolvePerson(input.memberId, input.canAdminister);
        const hold = yield* respondToCreditsHold(
          {
            agentId: input.agentId,
            requestId: input.requestId,
            action: input.action,
            person,
            ...(input.owner !== undefined ? { owner: input.owner } : {}),
          },
          input.actor,
        );
        return { _tag: "creditsHold", hold };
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
    turnPromptBlock,
    effectiveTimezone,
    effectiveMaxAgents,
    effectiveAgentTaskLimit,
    effectiveAgentMemoryLimit,
    effectiveMaxTurnsPerRun,
    effectiveNotificationRule,
    agentOverrides,
    getPlanCard,
    planCardEnabled,
    updatePlanCard,
    planStartAfterMs,
    browserComputerSharing,
    browserComputerSharingServerIds,
    setBrowserComputerSharing,
    agentDefaults,
    agentDefaultsOverview,
    updateAgentDefaults,
    setAgentDefaultChoice,
    effectiveBusyMessageMode,
    agentAutomationAllowed,
    agentNewChatAllowed,
    effectiveAutomationRunsPerHour,
    effectiveCommitCoAuthor,
    claudeCompactWindow,
    setClaudeCompactWindow,
    contextCompactionSizes,
    compactionSize,
    openBotContextCompactionSize,
    setContextCompactionSize,
    transferredContextCompactionSizes,
    mediaApprovalCredits,
    updateMediaApprovalCredits,
    creditsAskMuted,
    creditsAsksMutedForAll,
    setCreditsAskMuted,
    enableMediaAgents,
    registerPendingMediaApproval,
    registerPendingCreditsHold,
    pendingMediaApproval,
    pendingCreditsHold,
    readMediaApproval,
    respondToMediaApproval,
    respondToCreditsHold,
    recheckCreditsHolds,
    action,
  };
});
