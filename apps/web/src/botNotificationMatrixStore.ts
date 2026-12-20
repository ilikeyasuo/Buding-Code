import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type NotificationMatrixLevel = "all" | "needs-me" | "nothing";

export interface TimedMuteEntry {
  /** Epoch milliseconds when the mute expires, or null for indefinite mute. */
  readonly until: number | null;
}

interface BotNotificationMatrixState {
  readonly onlyMyAgents: boolean;
  readonly otherAgentKeys: ReadonlyArray<string>;
  readonly myAgentKeys: ReadonlyArray<string>;
  readonly botLevels: Readonly<Record<string, NotificationMatrixLevel>>;
  readonly channelLevels: Readonly<Record<string, NotificationMatrixLevel>>;
  readonly mutedEntries: Readonly<Record<string, TimedMuteEntry>>;
  readonly setOnlyMyAgents: (enabled: boolean) => void;
  readonly setBotOtherMember: (
    environmentId: EnvironmentId,
    botId: string,
    isOther: boolean,
  ) => void;
  readonly setBotLevel: (
    environmentId: EnvironmentId,
    botId: string,
    level: NotificationMatrixLevel,
  ) => void;
  readonly setChannelLevel: (
    environmentId: EnvironmentId,
    channelId: string,
    level: NotificationMatrixLevel,
  ) => void;
  readonly setMute: (key: string, durationMs: number | null) => void;
  readonly clearMute: (key: string) => void;
}

export const botMuteKey = (environmentId: EnvironmentId, botId: string) =>
  `bot:${environmentId}:${botId}`;

export const channelMuteKey = (environmentId: EnvironmentId, channelId: string) =>
  `channel:${environmentId}:${channelId}`;

export const useBotNotificationMatrixStore = create<BotNotificationMatrixState>()(
  persist(
    (set) => ({
      onlyMyAgents: false,
      otherAgentKeys: [],
      myAgentKeys: [],
      botLevels: {},
      channelLevels: {},
      mutedEntries: {},
      setOnlyMyAgents: (enabled) => set({ onlyMyAgents: enabled }),
      setBotOtherMember: (environmentId, botId, isOther) =>
        set((state) => {
          const key = botMuteKey(environmentId, botId);
          const currentOther = state.otherAgentKeys ?? [];
          const currentMy = state.myAgentKeys ?? [];
          const nextOther = isOther
            ? currentOther.includes(key)
              ? currentOther
              : [...currentOther, key]
            : currentOther.filter((entry) => entry !== key);
          const nextMy = isOther
            ? currentMy.filter((entry) => entry !== key)
            : currentMy.includes(key)
              ? currentMy
              : [...currentMy, key];
          if (nextOther === currentOther && nextMy === currentMy) return state;
          return {
            otherAgentKeys: nextOther,
            myAgentKeys: nextMy,
          };
        }),
      setBotLevel: (environmentId, botId, level) =>
        set((state) => ({
          botLevels: {
            ...state.botLevels,
            [botMuteKey(environmentId, botId)]: level,
          },
        })),
      setChannelLevel: (environmentId, channelId, level) =>
        set((state) => ({
          channelLevels: {
            ...state.channelLevels,
            [channelMuteKey(environmentId, channelId)]: level,
          },
        })),
      setMute: (key, durationMs) =>
        set((state) => ({
          mutedEntries: {
            ...state.mutedEntries,
            [key]: { until: durationMs === null ? null : Date.now() + durationMs },
          },
        })),
      clearMute: (key) =>
        set((state) => {
          if (!(key in state.mutedEntries)) return state;
          const next = { ...state.mutedEntries };
          delete next[key];
          return { mutedEntries: next };
        }),
    }),
    {
      name: "t3code:openbot-notification-matrix",
    },
  ),
);

export function isTimedMuteActive(entry: TimedMuteEntry | undefined, now = Date.now()): boolean {
  if (!entry) return false;
  if (entry.until === null) return true;
  return entry.until > now;
}

export function isBotTimedMuted(
  environmentId: EnvironmentId,
  botId: string,
  now = Date.now(),
): boolean {
  const entry =
    useBotNotificationMatrixStore.getState().mutedEntries[botMuteKey(environmentId, botId)];
  return isTimedMuteActive(entry, now);
}

export function isChannelTimedMuted(
  environmentId: EnvironmentId,
  channelId: string,
  now = Date.now(),
): boolean {
  const entry =
    useBotNotificationMatrixStore.getState().mutedEntries[channelMuteKey(environmentId, channelId)];
  return isTimedMuteActive(entry, now);
}

export function getBotNotificationLevel(
  environmentId: EnvironmentId,
  botId: string,
): NotificationMatrixLevel | null {
  return (
    useBotNotificationMatrixStore.getState().botLevels[botMuteKey(environmentId, botId)] ?? null
  );
}

export function getChannelNotificationLevel(
  environmentId: EnvironmentId,
  channelId: string,
): NotificationMatrixLevel {
  return (
    useBotNotificationMatrixStore.getState().channelLevels[
      channelMuteKey(environmentId, channelId)
    ] ?? "all"
  );
}

export function isOnlyMyAgentsEnabled(): boolean {
  return useBotNotificationMatrixStore.getState().onlyMyAgents;
}

export function resolveBotIsOtherMember(
  otherAgentKeys: ReadonlyArray<string>,
  myAgentKeys: ReadonlyArray<string>,
  key: string,
  defaultHidden: boolean,
): boolean {
  if (otherAgentKeys.includes(key)) return true;
  if (myAgentKeys.includes(key)) return false;
  return defaultHidden;
}

export function isBotOtherMember(
  environmentId: EnvironmentId,
  botId: string,
  defaultHidden = false,
): boolean {
  const state = useBotNotificationMatrixStore.getState();
  return resolveBotIsOtherMember(
    state.otherAgentKeys ?? [],
    state.myAgentKeys ?? [],
    botMuteKey(environmentId, botId),
    defaultHidden,
  );
}
