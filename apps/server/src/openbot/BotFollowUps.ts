import {
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotChannelError,
  type OpenBotAssistanceOffer,
  type OpenBotAssistanceOfferKind,
  type OpenBotAssistanceSettings,
  type OpenBotAssistanceSnapshot,
  type OpenBotFollowUpItem,
  type OpenBotFollowUpMailbox,
  type OpenBotFollowUpPreferences,
  type OpenBotFollowUpPullLink,
  type OpenBotFollowUpSettings,
  type OpenBotFollowUpWatch,
  type OpenBotFollowUpsAction,
  type OpenBotFollowUpsResult,
  type OpenBotFollowUpsSnapshot,
} from "@t3tools/contracts";
import type { OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const FOLLOW_UP_ITEMS_LIMIT = 80;
const FOLLOW_UP_WATCHES_LIMIT = 5;
const FOLLOW_UP_DAILY_REVIEWS_LIMIT = 12;
const ASSISTANCE_OFFERS_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1_000;
const HOUR_MS = 60 * 60 * 1_000;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

interface StoredFollowUpEntry {
  item: OpenBotFollowUpItem;
  previous?: OpenBotFollowUpItem | undefined;
}

interface StoredFollowUpState {
  preferences: OpenBotFollowUpPreferences | null;
  included: boolean;
  settings: OpenBotFollowUpSettings;
  revision: number;
  items: StoredFollowUpEntry[];
  watches: OpenBotFollowUpWatch[];
  unwatched: OpenBotFollowUpPullLink[];
  pending: number;
  reviewing: boolean;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  day: string;
  reviews: number;
  issue: OpenBotFollowUpsSnapshot["issue"];
}

interface StoredAssistanceState {
  version: 1;
  revision: number;
  settings: OpenBotAssistanceSettings;
  offers: OpenBotAssistanceOffer[];
  stopped: OpenBotAssistanceOfferKind[];
  ratings: Array<{ kind: OpenBotAssistanceOfferKind; accepted: boolean }>;
  quiet: Array<{ kind: OpenBotAssistanceOfferKind; until: string }>;
  lastCheckedAt: string | null;
  nextCheckAt: string | null;
  pending: number;
  issue: OpenBotAssistanceSnapshot["issue"];
  usage: {
    day: string;
    reviews: number;
    investigations: number;
    tokens: number;
    unknown: number;
    costMicros: number;
    reservedMicros: number;
  };
}

export interface BotFollowUpsHooks {
  readonly changed: () => void;
  readonly listAgents: () => ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly listMailboxes?: () => ReadonlyArray<OpenBotFollowUpMailbox>;
  readonly githubAvailable?: () => boolean;
  readonly now?: () => number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));
const dayKey = (ms: number): string => isoFromMs(ms).slice(0, 10);

const defaultTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const isValidTimezone = (zone: string): boolean => {
  if (!zone || zone.length > 80) return false;
  try {
    const formatter = new Intl.DateTimeFormat("en", { timeZone: zone });
    return formatter.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
};

const defaultFollowUpSettings = (timezone = defaultTimezone()): OpenBotFollowUpSettings => ({
  enabled: true,
  agentIds: null,
  topics: ["commitment", "waiting", "goal"],
  focus: "",
  timezone: isValidTimezone(timezone) ? timezone : "UTC",
  startHour: 9,
  endHour: 19,
  alerts: true,
  mailboxId: null,
  mailAgentId: null,
  github: false,
});

const defaultAssistanceSettings = (): OpenBotAssistanceSettings => ({
  agentId: null,
  selection: null,
  frequency: "normal",
  contact: false,
  allowUnpriced: false,
  dailyLimitCents: null,
  reservePercent: 0,
});

const initialFollowUpState = (): StoredFollowUpState => ({
  preferences: null,
  included: true,
  settings: defaultFollowUpSettings(),
  revision: 0,
  items: [],
  watches: [],
  unwatched: [],
  pending: 0,
  reviewing: false,
  lastCheckedAt: null,
  nextCheckAt: null,
  day: "",
  reviews: 0,
  issue: null,
});

const initialAssistanceState = (nowMs: number): StoredAssistanceState => ({
  version: 1,
  revision: 0,
  settings: defaultAssistanceSettings(),
  offers: [],
  stopped: [],
  ratings: [],
  quiet: [],
  lastCheckedAt: null,
  nextCheckAt: null,
  pending: 0,
  issue: null,
  usage: {
    day: dayKey(nowMs),
    reviews: 0,
    investigations: 0,
    tokens: 0,
    unknown: 0,
    costMicros: 0,
    reservedMicros: 0,
  },
});

const computeNextScheduleCheck = (
  settings: OpenBotFollowUpSettings,
  nowMs: number,
): string | null => {
  if (!settings.enabled) return null;
  return isoFromMs(nowMs + HOUR_MS);
};

const validateSettings = (settings: OpenBotFollowUpSettings): string | null => {
  if (!isValidTimezone(settings.timezone)) return `Invalid time zone: ${settings.timezone}`;
  if (settings.startHour < 0 || settings.startHour > 23)
    return "startHour must be between 0 and 23.";
  if (settings.endHour < 1 || settings.endHour > 24) return "endHour must be between 1 and 24.";
  if (settings.startHour >= settings.endHour) return "startHour must be less than endHour.";
  if (settings.enabled && settings.topics.length === 0) {
    return "Select at least one follow-up topic when follow-ups are enabled.";
  }
  if (settings.enabled && settings.agentIds !== null && settings.agentIds.length === 0) {
    return "Select at least one agent when follow-ups are enabled.";
  }
  if (settings.mailboxId !== null && settings.mailAgentId === null) {
    return "mailAgentId is required when mailboxId is set.";
  }
  if (settings.mailboxId === null && settings.mailAgentId !== null) {
    return "mailboxId is required when mailAgentId is set.";
  }
  return null;
};

const selectTodayIds = (items: ReadonlyArray<OpenBotFollowUpItem>, nowMs: number): string[] => {
  const nowIso = isoFromMs(nowMs);
  const open = items.filter(
    (item) => item.state === "open" && (item.snoozedUntil === null || item.snoozedUntil <= nowIso),
  );
  open.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.dueAt && b.dueAt && a.dueAt !== b.dueAt) return a.dueAt.localeCompare(b.dueAt);
    if (a.dueAt && !b.dueAt) return -1;
    if (!a.dueAt && b.dueAt) return 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
  return open.slice(0, 3).map((item) => item.id);
};

export const makeBotFollowUps = Effect.fn("OpenBot.followUps")(function* (
  database: OpenBotDatabase,
  hooks: BotFollowUpsHooks,
) {
  const random = yield* SecureRandom.SecureRandom;
  const db = database.connection;
  const lock = Semaphore.makeUnsafe(1);

  // Migrations 0082 & 0086 create these tables; ensure defensively for standalone test DBs.
  db.exec(`
    CREATE TABLE IF NOT EXISTS proactive_follow_ups (
      member_id TEXT PRIMARY KEY NOT NULL,
      state_json TEXT NOT NULL CHECK(json_valid(state_json)),
      next_due_at TEXT
    );
    CREATE TABLE IF NOT EXISTS proactive_assistance (
      member_id TEXT PRIMARY KEY NOT NULL,
      state_json TEXT NOT NULL CHECK(json_valid(state_json))
    );
    CREATE TABLE IF NOT EXISTS proactive_assistance_accounts (
      provider_key TEXT PRIMARY KEY NOT NULL,
      state_json TEXT NOT NULL CHECK(json_valid(state_json))
    );
  `);

  const nowMsEffect = (): Effect.Effect<number> =>
    hooks.now ? Effect.sync(hooks.now) : Clock.currentTimeMillis;

  const nowMsSync = (): number =>
    hooks.now ? hooks.now() : DateTime.toEpochMillis(DateTime.nowUnsafe());

  const stmtReadFollowUp = db.prepare(
    "SELECT state_json FROM proactive_follow_ups WHERE member_id = ?",
  );
  const stmtWriteFollowUp = db.prepare(
    `INSERT INTO proactive_follow_ups (member_id, state_json, next_due_at)
     VALUES (?, ?, ?)
     ON CONFLICT(member_id) DO UPDATE SET
       state_json = excluded.state_json,
       next_due_at = excluded.next_due_at`,
  );
  const stmtDeleteFollowUp = db.prepare("DELETE FROM proactive_follow_ups WHERE member_id = ?");
  const stmtReadAssistance = db.prepare(
    "SELECT state_json FROM proactive_assistance WHERE member_id = ?",
  );
  const stmtWriteAssistance = db.prepare(
    `INSERT INTO proactive_assistance (member_id, state_json)
     VALUES (?, ?)
     ON CONFLICT(member_id) DO UPDATE SET state_json = excluded.state_json`,
  );
  const stmtDeleteAssistance = db.prepare("DELETE FROM proactive_assistance WHERE member_id = ?");

  const readFollowUpState = (memberId: string): StoredFollowUpState => {
    const row = stmtReadFollowUp.get(memberId) as { state_json?: unknown } | undefined;
    if (!row || typeof row.state_json !== "string") return initialFollowUpState();
    try {
      const parsed = parseJsonUnknown(row.state_json);
      if (!isRecord(parsed)) return initialFollowUpState();
      const fallback = initialFollowUpState();
      const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
      const items: StoredFollowUpEntry[] = [];
      for (const entry of rawItems) {
        if (isRecord(entry) && isRecord(entry.item) && typeof entry.item.id === "string") {
          items.push({
            item: entry.item as unknown as OpenBotFollowUpItem,
            ...(isRecord(entry.previous)
              ? { previous: entry.previous as unknown as OpenBotFollowUpItem }
              : {}),
          });
        }
      }
      return {
        preferences: isRecord(parsed.preferences)
          ? (parsed.preferences as unknown as OpenBotFollowUpPreferences)
          : null,
        included: typeof parsed.included === "boolean" ? parsed.included : true,
        settings: isRecord(parsed.settings)
          ? {
              ...fallback.settings,
              ...(parsed.settings as Partial<OpenBotFollowUpSettings>),
            }
          : fallback.settings,
        revision:
          typeof parsed.revision === "number" ? Math.max(0, Math.trunc(parsed.revision)) : 0,
        items,
        watches: Array.isArray(parsed.watches)
          ? (parsed.watches as unknown as OpenBotFollowUpWatch[])
          : [],
        unwatched: Array.isArray(parsed.unwatched)
          ? (parsed.unwatched as unknown as OpenBotFollowUpPullLink[])
          : [],
        pending: typeof parsed.pending === "number" ? Math.max(0, Math.trunc(parsed.pending)) : 0,
        reviewing: parsed.reviewing === true,
        lastCheckedAt: typeof parsed.lastCheckedAt === "string" ? parsed.lastCheckedAt : null,
        nextCheckAt: typeof parsed.nextCheckAt === "string" ? parsed.nextCheckAt : null,
        day: typeof parsed.day === "string" ? parsed.day : "",
        reviews: typeof parsed.reviews === "number" ? Math.max(0, Math.trunc(parsed.reviews)) : 0,
        issue:
          typeof parsed.issue === "string"
            ? (parsed.issue as OpenBotFollowUpsSnapshot["issue"])
            : null,
      };
    } catch {
      return initialFollowUpState();
    }
  };

  const writeFollowUpState = (memberId: string, state: StoredFollowUpState): void => {
    const dueCandidates: string[] = [];
    if (state.nextCheckAt) dueCandidates.push(state.nextCheckAt);
    for (const entry of state.items) {
      if (entry.item.state === "open" && entry.item.snoozedUntil) {
        dueCandidates.push(entry.item.snoozedUntil);
      }
    }
    dueCandidates.sort();
    stmtWriteFollowUp.run(memberId, encodeJsonUnknown(state), dueCandidates[0] ?? null);
  };

  const readAssistanceState = (memberId: string, nowMs: number): StoredAssistanceState => {
    const row = stmtReadAssistance.get(memberId) as { state_json?: unknown } | undefined;
    if (!row || typeof row.state_json !== "string") return initialAssistanceState(nowMs);
    try {
      const parsed = parseJsonUnknown(row.state_json);
      if (!isRecord(parsed)) return initialAssistanceState(nowMs);
      const fallback = initialAssistanceState(nowMs);
      const today = dayKey(nowMs);
      const rawUsage = isRecord(parsed.usage) ? parsed.usage : null;
      const usage =
        rawUsage && typeof rawUsage.day === "string" && rawUsage.day >= today
          ? {
              day: rawUsage.day,
              reviews: typeof rawUsage.reviews === "number" ? rawUsage.reviews : 0,
              investigations:
                typeof rawUsage.investigations === "number" ? rawUsage.investigations : 0,
              tokens: typeof rawUsage.tokens === "number" ? rawUsage.tokens : 0,
              unknown: typeof rawUsage.unknown === "number" ? rawUsage.unknown : 0,
              costMicros: typeof rawUsage.costMicros === "number" ? rawUsage.costMicros : 0,
              reservedMicros:
                typeof rawUsage.reservedMicros === "number" ? rawUsage.reservedMicros : 0,
            }
          : fallback.usage;
      return {
        version: 1,
        revision:
          typeof parsed.revision === "number" ? Math.max(0, Math.trunc(parsed.revision)) : 0,
        settings: isRecord(parsed.settings)
          ? {
              ...fallback.settings,
              ...(parsed.settings as Partial<OpenBotAssistanceSettings>),
            }
          : fallback.settings,
        offers: Array.isArray(parsed.offers)
          ? (parsed.offers as unknown as OpenBotAssistanceOffer[])
          : [],
        stopped: Array.isArray(parsed.stopped)
          ? (parsed.stopped as unknown as OpenBotAssistanceOfferKind[])
          : [],
        ratings: Array.isArray(parsed.ratings)
          ? (parsed.ratings as unknown as StoredAssistanceState["ratings"])
          : [],
        quiet: Array.isArray(parsed.quiet)
          ? (parsed.quiet as unknown as StoredAssistanceState["quiet"])
          : [],
        lastCheckedAt: typeof parsed.lastCheckedAt === "string" ? parsed.lastCheckedAt : null,
        nextCheckAt: typeof parsed.nextCheckAt === "string" ? parsed.nextCheckAt : null,
        pending: typeof parsed.pending === "number" ? Math.max(0, Math.trunc(parsed.pending)) : 0,
        issue:
          typeof parsed.issue === "string"
            ? (parsed.issue as OpenBotAssistanceSnapshot["issue"])
            : null,
        usage,
      };
    } catch {
      return initialAssistanceState(nowMs);
    }
  };

  const writeAssistanceState = (memberId: string, state: StoredAssistanceState): void => {
    stmtWriteAssistance.run(memberId, encodeJsonUnknown(state));
  };

  const buildSnapshot = (memberId: string, nowMs: number): OpenBotFollowUpsSnapshot => {
    const state = readFollowUpState(memberId);
    const assistance = readAssistanceState(memberId, nowMs);
    const nowIso = isoFromMs(nowMs);
    const today = dayKey(nowMs);
    const items = state.items.map((entry) => {
      if (
        entry.item.state === "open" &&
        entry.item.snoozedUntil !== null &&
        entry.item.snoozedUntil <= nowIso
      ) {
        return { ...entry.item, snoozedUntil: null, resumedAt: nowIso };
      }
      return entry.item;
    });
    const resetAt = isoFromMs(Date.parse(`${assistance.usage.day}T00:00:00.000Z`) + DAY_MS);
    const activeOffers = assistance.offers.filter((offer) => offer.expiresAt > nowIso);

    return {
      preferences: state.preferences,
      included: state.included,
      agents: hooks.listAgents().map((agent) => ({ id: agent.id, name: agent.name })),
      settings: state.settings,
      revision: state.revision,
      items,
      today: selectTodayIds(items, nowMs),
      reviewing: state.reviewing,
      pending: state.pending,
      watches: state.watches,
      unwatched: state.unwatched,
      lastCheckedAt: state.lastCheckedAt,
      nextCheckAt: state.nextCheckAt,
      reviewsToday: state.day === today ? state.reviews : 0,
      issue: state.issue,
      mailboxes: [...(hooks.listMailboxes?.() ?? [])],
      githubAvailable: hooks.githubAvailable?.() ?? false,
      assistance: {
        revision: assistance.revision,
        settings: assistance.settings,
        choices: [],
        offers: activeOffers,
        stopped: assistance.stopped,
        ratings: assistance.ratings,
        quiet: assistance.quiet.filter((entry) => entry.until > nowIso),
        lastCheckedAt: assistance.lastCheckedAt,
        nextCheckAt: assistance.nextCheckAt,
        pending: assistance.pending,
        issue: assistance.issue,
        usage: {
          reviews: assistance.usage.reviews,
          investigations: assistance.usage.investigations,
          tokens: assistance.usage.tokens,
          unknown: assistance.usage.unknown,
          costMicros: assistance.usage.costMicros,
          reservedMicros: assistance.usage.reservedMicros,
          resetAt,
        },
        account: null,
      },
    };
  };

  const snapshot = (memberId: string = OPENBOT_LOCAL_MEMBER_ID): OpenBotFollowUpsSnapshot =>
    buildSnapshot(memberId, nowMsSync());

  const action = Effect.fn("OpenBot.followUpsAction")(function* (
    input: OpenBotFollowUpsAction,
    memberId: string = OPENBOT_LOCAL_MEMBER_ID,
  ): Effect.fn.Return<OpenBotFollowUpsResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const nowMs = yield* nowMsEffect();
        const nowIso = isoFromMs(nowMs);
        const state = readFollowUpState(memberId);

        switch (input._tag) {
          case "updateSettings": {
            const invalid = validateSettings(input.settings);
            if (invalid) return yield* refused(invalid);
            if (input.revision !== undefined && input.revision !== state.revision) {
              return yield* refused(
                "Follow-up settings changed concurrently. Reload and try again.",
              );
            }
            const next: StoredFollowUpState = {
              ...state,
              settings: input.settings,
              revision: state.revision + 1,
              nextCheckAt: computeNextScheduleCheck(input.settings, nowMs),
              issue: null,
            };
            writeFollowUpState(memberId, next);
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "updatePreferences": {
            if (input.preferences !== null) {
              if (!isValidTimezone(input.preferences.timezone)) {
                return yield* refused(`Invalid time zone: ${input.preferences.timezone}`);
              }
              if (input.preferences.startHour >= input.preferences.endHour) {
                return yield* refused("startHour must be less than endHour.");
              }
              if (input.preferences.topics.length === 0) {
                return yield* refused("Select at least one follow-up topic.");
              }
            }
            const nextSettings =
              input.preferences === null
                ? state.settings
                : {
                    ...state.settings,
                    enabled: input.preferences.enabled,
                    topics: [...input.preferences.topics],
                    timezone: input.preferences.timezone,
                    startHour: input.preferences.startHour,
                    endHour: input.preferences.endHour,
                    alerts: input.preferences.alerts,
                  };
            const next: StoredFollowUpState = {
              ...state,
              preferences: input.preferences,
              settings: nextSettings,
              revision: state.revision + 1,
              nextCheckAt: computeNextScheduleCheck(nextSettings, nowMs),
            };
            writeFollowUpState(memberId, next);
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "setIncluded": {
            if (input.revision !== undefined && input.revision !== state.revision) {
              return yield* refused("Follow-up inclusion changed concurrently.");
            }
            const next: StoredFollowUpState = {
              ...state,
              included: input.included,
              revision: state.revision + 1,
            };
            writeFollowUpState(memberId, next);
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "createItem": {
            const id = yield* random.uuidV4();
            const item: OpenBotFollowUpItem = {
              id,
              agentId: input.agentId,
              topic: input.topic,
              source: input.source ?? "chat",
              messageId: input.messageId ?? null,
              title: input.title,
              reason: input.reason,
              evidence: input.evidence ?? "",
              draft: input.draft ?? null,
              dueAt: input.dueAt ?? null,
              snoozedUntil: null,
              state: "open",
              pinned: input.pinned ?? false,
              updatedAt: nowIso,
              sourceAt: nowIso,
            };
            const nextItems = [{ item }, ...state.items].slice(0, FOLLOW_UP_ITEMS_LIMIT);
            const next: StoredFollowUpState = {
              ...state,
              items: nextItems,
              revision: state.revision + 1,
            };
            writeFollowUpState(memberId, next);
            hooks.changed();
            return {
              _tag: "item" as const,
              item,
              snapshot: buildSnapshot(memberId, nowMs),
            };
          }

          case "itemAction": {
            const index = state.items.findIndex((entry) => entry.item.id === input.id);
            if (index < 0) return yield* notFound(`Follow-up ${input.id} not found.`);
            const current = state.items[index]!;
            let updated: OpenBotFollowUpItem;
            switch (input.action) {
              case "done":
              case "accept":
                updated = {
                  ...current.item,
                  state: "done",
                  snoozedUntil: null,
                  updatedAt: nowIso,
                };
                break;
              case "dismiss":
                updated = {
                  ...current.item,
                  state: "dismissed",
                  snoozedUntil: null,
                  updatedAt: nowIso,
                };
                break;
              case "reopen":
                updated = {
                  ...current.item,
                  state: "open",
                  snoozedUntil: null,
                  updatedAt: nowIso,
                };
                break;
              case "pin":
                updated = { ...current.item, pinned: true, updatedAt: nowIso };
                break;
              case "unpin":
                updated = { ...current.item, pinned: false, updatedAt: nowIso };
                break;
              case "unsnooze":
                updated = {
                  ...current.item,
                  snoozedUntil: null,
                  resumedAt: nowIso,
                  updatedAt: nowIso,
                };
                break;
            }
            const nextItems = [...state.items];
            nextItems[index] = { item: updated, previous: current.item };
            writeFollowUpState(memberId, {
              ...state,
              items: nextItems,
              revision: state.revision + 1,
            });
            hooks.changed();
            return {
              _tag: "item" as const,
              item: updated,
              snapshot: buildSnapshot(memberId, nowMs),
            };
          }

          case "snoozeItem": {
            const untilMs = Date.parse(input.until);
            if (!Number.isFinite(untilMs)) {
              return yield* refused("Snooze time must be a valid ISO timestamp.");
            }
            const index = state.items.findIndex((entry) => entry.item.id === input.id);
            if (index < 0) return yield* notFound(`Follow-up ${input.id} not found.`);
            const current = state.items[index]!;
            const updated: OpenBotFollowUpItem = {
              ...current.item,
              state: "open",
              snoozedUntil: isoFromMs(untilMs),
              updatedAt: nowIso,
            };
            const nextItems = [...state.items];
            nextItems[index] = { item: updated, previous: current.item };
            writeFollowUpState(memberId, {
              ...state,
              items: nextItems,
              revision: state.revision + 1,
            });
            hooks.changed();
            return {
              _tag: "item" as const,
              item: updated,
              snapshot: buildSnapshot(memberId, nowMs),
            };
          }

          case "editItem": {
            const index = state.items.findIndex((entry) => entry.item.id === input.id);
            if (index < 0) return yield* notFound(`Follow-up ${input.id} not found.`);
            const current = state.items[index]!;
            if (input.updatedAt !== undefined && current.item.updatedAt !== input.updatedAt) {
              return yield* refused("Follow-up was modified elsewhere. Reload and try again.");
            }
            const updated: OpenBotFollowUpItem = {
              ...current.item,
              title: input.title,
              dueAt: input.dueAt,
              updatedAt: nowIso,
            };
            const nextItems = [...state.items];
            nextItems[index] = { item: updated, previous: current.item };
            writeFollowUpState(memberId, {
              ...state,
              items: nextItems,
              revision: state.revision + 1,
            });
            hooks.changed();
            return {
              _tag: "item" as const,
              item: updated,
              snapshot: buildSnapshot(memberId, nowMs),
            };
          }

          case "undoItem": {
            const index = state.items.findIndex((entry) => entry.item.id === input.id);
            if (index < 0) return yield* notFound(`Follow-up ${input.id} not found.`);
            const current = state.items[index]!;
            if (!current.previous || current.item.updatedAt !== input.updatedAt) {
              return yield* refused("Cannot undo this follow-up change.");
            }
            const restored: OpenBotFollowUpItem = {
              ...current.previous,
              updatedAt: nowIso,
            };
            const nextItems = [...state.items];
            nextItems[index] = { item: restored };
            writeFollowUpState(memberId, {
              ...state,
              items: nextItems,
              revision: state.revision + 1,
            });
            hooks.changed();
            return {
              _tag: "item" as const,
              item: restored,
              snapshot: buildSnapshot(memberId, nowMs),
            };
          }

          case "deleteItem": {
            const nextItems = state.items.filter((entry) => entry.item.id !== input.id);
            if (nextItems.length === state.items.length) {
              return yield* notFound(`Follow-up ${input.id} not found.`);
            }
            writeFollowUpState(memberId, {
              ...state,
              items: nextItems,
              revision: state.revision + 1,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "reviewNow": {
            const today = dayKey(nowMs);
            const reviews = state.day === today ? state.reviews : 0;
            if (reviews >= FOLLOW_UP_DAILY_REVIEWS_LIMIT) {
              writeFollowUpState(memberId, { ...state, issue: "budget" });
              hooks.changed();
              return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
            }
            const resumedItems = state.items.map((entry) => {
              if (
                entry.item.state === "open" &&
                entry.item.snoozedUntil !== null &&
                entry.item.snoozedUntil <= nowIso
              ) {
                return {
                  ...entry,
                  item: {
                    ...entry.item,
                    snoozedUntil: null,
                    resumedAt: nowIso,
                    updatedAt: nowIso,
                  },
                };
              }
              return entry;
            });
            writeFollowUpState(memberId, {
              ...state,
              items: resumedItems,
              day: today,
              reviews: reviews + 1,
              lastCheckedAt: nowIso,
              nextCheckAt: computeNextScheduleCheck(state.settings, nowMs),
              pending: 0,
              reviewing: false,
              issue: null,
              revision: state.revision + 1,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "watchPull": {
            const exists = state.watches.some(
              (watch) => watch.repo === input.repo && watch.number === input.number,
            );
            const nextWatches = exists
              ? state.watches
              : [
                  ...state.watches,
                  { repo: input.repo, number: input.number, nextCheck: isoFromMs(nowMs + HOUR_MS) },
                ].slice(-FOLLOW_UP_WATCHES_LIMIT);
            const nextUnwatched = state.unwatched.filter(
              (link) => !(link.repo === input.repo && link.number === input.number),
            );
            writeFollowUpState(memberId, {
              ...state,
              watches: nextWatches,
              unwatched: nextUnwatched,
              revision: state.revision + 1,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "unwatchPull": {
            const nextWatches = state.watches.filter(
              (watch) => !(watch.repo === input.repo && watch.number === input.number),
            );
            const alreadyUnwatched = state.unwatched.some(
              (link) => link.repo === input.repo && link.number === input.number,
            );
            const nextUnwatched = alreadyUnwatched
              ? state.unwatched
              : [...state.unwatched, { repo: input.repo, number: input.number }].slice(
                  -FOLLOW_UP_WATCHES_LIMIT,
                );
            writeFollowUpState(memberId, {
              ...state,
              watches: nextWatches,
              unwatched: nextUnwatched,
              revision: state.revision + 1,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "forgetAll": {
            if (input.revision !== undefined && input.revision !== state.revision) {
              return yield* refused("Follow-up state changed concurrently.");
            }
            stmtDeleteAssistance.run(memberId);
            stmtDeleteFollowUp.run(memberId);
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "updateAssistanceSettings": {
            const assistance = readAssistanceState(memberId, nowMs);
            if (input.revision !== undefined && input.revision !== assistance.revision) {
              return yield* refused("Proactive assistance settings changed concurrently.");
            }
            if ((input.settings.agentId === null) !== (input.settings.selection === null)) {
              return yield* refused("agentId and selection must be set or cleared together.");
            }
            writeAssistanceState(memberId, {
              ...assistance,
              settings: input.settings,
              revision: assistance.revision + 1,
              nextCheckAt: input.settings.contact ? isoFromMs(nowMs + HOUR_MS) : null,
              issue: null,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "createAssistanceOffer": {
            const assistance = readAssistanceState(memberId, nowMs);
            if (assistance.stopped.includes(input.kind)) {
              return yield* refused(`Offer kind "${input.kind}" is stopped by the user.`);
            }
            const id = yield* random.uuidV4();
            const expiresAt = isoFromMs(nowMs + (input.expiresInHours ?? 48) * HOUR_MS);
            const offer: OpenBotAssistanceOffer = {
              id,
              kind: input.kind,
              version: 1,
              message: input.message,
              draft: input.draft,
              expiresAt,
              laterUntil: null,
              sources: [
                {
                  messageId: input.messageId ?? null,
                  evidence: input.evidence ?? input.message.slice(0, 240),
                  at: nowIso,
                },
              ],
            };
            writeAssistanceState(memberId, {
              ...assistance,
              offers: [offer, ...assistance.offers].slice(0, ASSISTANCE_OFFERS_LIMIT),
              revision: assistance.revision + 1,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "assistanceOfferAction": {
            const assistance = readAssistanceState(memberId, nowMs);
            const target = assistance.offers.find((offer) => offer.id === input.id);
            if (!target) return yield* notFound(`Assistance offer ${input.id} not found.`);
            if (input.version !== undefined && target.version !== input.version) {
              return yield* refused("Assistance offer version mismatch.");
            }
            let nextOffers = assistance.offers;
            let nextStopped = assistance.stopped;
            let nextRatings = assistance.ratings;
            if (input.action === "accept" || input.action === "dismiss") {
              nextOffers = assistance.offers.filter((offer) => offer.id !== input.id);
              nextRatings = [
                ...assistance.ratings.filter((r) => r.kind !== target.kind),
                { kind: target.kind, accepted: input.action === "accept" },
              ];
            } else if (input.action === "stop") {
              nextOffers = assistance.offers.filter((offer) => offer.kind !== target.kind);
              nextStopped = [...new Set([...assistance.stopped, target.kind])];
            } else if (input.action === "later") {
              const laterUntil = isoFromMs(nowMs + 4 * HOUR_MS);
              nextOffers = assistance.offers.map((offer) =>
                offer.id === input.id
                  ? { ...offer, version: offer.version + 1, laterUntil }
                  : offer,
              );
            } else if (input.action === "resume") {
              nextOffers = assistance.offers.map((offer) =>
                offer.id === input.id
                  ? { ...offer, version: offer.version + 1, laterUntil: null }
                  : offer,
              );
            }
            writeAssistanceState(memberId, {
              ...assistance,
              offers: nextOffers,
              stopped: nextStopped,
              ratings: nextRatings,
              revision: assistance.revision + 1,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }

          case "resetAssistance": {
            const assistance = readAssistanceState(memberId, nowMs);
            if (input.revision !== undefined && input.revision !== assistance.revision) {
              return yield* refused("Proactive assistance state changed concurrently.");
            }
            writeAssistanceState(memberId, {
              ...initialAssistanceState(nowMs),
              revision: assistance.revision + 1,
            });
            hooks.changed();
            return { _tag: "snapshot" as const, snapshot: buildSnapshot(memberId, nowMs) };
          }
        }
      }),
    );
  });

  return {
    snapshot,
    action,
  };
});

export type BotFollowUps = Effect.Success<ReturnType<typeof makeBotFollowUps>>;
