import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import type { RelayAgentActivityAggregateState } from "@t3tools/contracts/relay";
import { getMessages } from "gt-react-native";
import { Platform } from "react-native";

import { loadPreferences } from "../../persistence/imperative";
import {
  AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
  agentActivityText,
} from "../../widgets/agentActivityWidgetTimeline";
import { openbotBotDeepLink, openbotChannelDeepLink } from "../../widgets/openbotWidgetBridge";
import {
  isKnownHiddenOpenBotAgent,
  shouldNotifyForOpenBotAgent,
} from "../openbot/openbotNotificationFilter";
import { getAgentLiveActivities, startAgentLiveActivity } from "./agentLiveActivity";
import {
  endAndroidLocalAgentActivity,
  publishAndroidLocalAgentActivity,
} from "./androidNotifications";

export interface OpenBotLiveActivityInput {
  readonly environmentId: EnvironmentId;
  readonly kind: "channel" | "bot" | "voice";
  readonly targetKind?: "channel" | "bot" | undefined;
  readonly targetId: string;
  readonly targetName: string;
  readonly botName?: string;
  readonly hidden?: boolean | undefined;
  readonly statusText: string;
  readonly phase:
    | "starting"
    | "running"
    | "waiting_for_approval"
    | "waiting_for_input"
    | "completed"
    | "failed";
}

type ActivityItem = RelayAgentActivityAggregateState["activities"][number];

const activeOpenBotEntries = new Map<string, ActivityItem>();

function entryKey(input: Pick<OpenBotLiveActivityInput, "environmentId" | "kind" | "targetId">) {
  return `${input.environmentId}:${input.kind}:${input.targetId}`;
}

export function buildOpenBotLiveActivityItem(
  input: OpenBotLiveActivityInput,
  nowIso: string,
): ActivityItem {
  const isBotTarget =
    input.kind === "bot" ||
    (input.kind === "voice" &&
      (input.targetKind === "bot" || (input.targetKind === undefined && Boolean(input.botName))));
  const deepLink = isBotTarget
    ? openbotBotDeepLink(input.environmentId, input.targetId)
    : openbotChannelDeepLink(input.environmentId, input.targetId);
  return {
    environmentId: input.environmentId,
    threadId: ThreadId.make(`openbot:${input.kind}:${input.targetId}`),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product brand name
    projectTitle: input.kind === "voice" ? "OpenBot Voice" : "OpenBot",
    threadTitle: input.kind === "channel" ? `#${input.targetName}` : input.targetName,
    modelTitle: input.botName ?? "",
    phase: input.phase,
    status: input.statusText,
    updatedAt: nowIso,
    deepLink,
  };
}

export function getActiveOpenBotLiveActivityItems(): ReadonlyArray<ActivityItem> {
  return [...activeOpenBotEntries.values()];
}

export async function syncOpenBotLiveActivity(input: OpenBotLiveActivityInput): Promise<void> {
  const key = entryKey(input);
  const nowIso = new Date().toISOString();
  if (input.phase === "completed" || input.phase === "failed") {
    if (!activeOpenBotEntries.has(key)) return;
    activeOpenBotEntries.delete(key);
  } else {
    const hidden = input.hidden ?? isKnownHiddenOpenBotAgent(input.environmentId, input.targetId);
    if (
      input.kind === "bot" &&
      !shouldNotifyForOpenBotAgent(input.environmentId, input.targetId, hidden)
    ) {
      return;
    }
    activeOpenBotEntries.set(key, buildOpenBotLiveActivityItem(input, nowIso));
  }

  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  const preferences = await loadPreferences().catch(() => null);
  if (preferences?.liveActivitiesEnabled === false) return;

  const items = [...activeOpenBotEntries.values()];
  if (items.length === 0) {
    if (Platform.OS === "android") {
      try {
        endAndroidLocalAgentActivity();
      } catch {
        // Non-fatal when Android notifications are unavailable or disabled by OS.
      }
      return;
    }
    try {
      for (const activity of getAgentLiveActivities()) {
        await activity.end("immediate");
      }
    } catch {
      // Non-fatal when Live Activities are unavailable or disabled by OS.
    }
    return;
  }

  const m = await getMessages();
  const staleDate = new Date(Date.now() + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS);
  const payload = {
    text: agentActivityText(items.length, m),
    title: "Bud Code",
    subtitle: items[0]!.status,
    activeCount: items.length,
    updatedAt: nowIso,
    activities: items,
  };

  if (Platform.OS === "android") {
    try {
      publishAndroidLocalAgentActivity(JSON.stringify(payload), staleDate.getTime());
    } catch {
      // Non-fatal when Android notifications are unavailable or disabled by OS.
    }
    return;
  }

  try {
    const existing = getAgentLiveActivities();
    if (existing.length > 0) {
      await existing[0]!.update(payload, staleDate);
    } else {
      startAgentLiveActivity(payload, staleDate);
    }
  } catch {
    // Non-fatal when Live Activities are unavailable or disabled by OS.
  }
}

async function publishRemainingOpenBotLiveActivity(
  items: ReadonlyArray<ActivityItem>,
): Promise<void> {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  const preferences = await loadPreferences().catch(() => null);
  if (preferences?.liveActivitiesEnabled === false) return;
  const nowIso = new Date().toISOString();
  const m = await getMessages();
  const staleDate = new Date(Date.now() + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS);
  const payload = {
    text: agentActivityText(items.length, m),
    title: "Bud Code",
    subtitle: items[0]!.status,
    activeCount: items.length,
    updatedAt: nowIso,
    activities: [...items],
  };
  if (Platform.OS === "android") {
    try {
      publishAndroidLocalAgentActivity(JSON.stringify(payload), staleDate.getTime());
    } catch {}
    return;
  }
  try {
    const existing = getAgentLiveActivities();
    if (existing.length > 0) {
      await existing[0]!.update(payload, staleDate);
    }
  } catch {}
}

export function clearOpenBotLiveActivityTarget(
  environmentId: EnvironmentId,
  kind: "channel" | "bot" | "voice",
  targetId: string,
): void {
  const removed = activeOpenBotEntries.delete(entryKey({ environmentId, kind, targetId }));
  if (!removed) return;
  const remaining = [...activeOpenBotEntries.values()];
  if (remaining.length === 0) {
    if (Platform.OS === "android") {
      try {
        endAndroidLocalAgentActivity();
      } catch {}
    } else if (Platform.OS === "ios") {
      try {
        for (const activity of getAgentLiveActivities()) {
          void activity.end("immediate").catch(() => undefined);
        }
      } catch {}
    }
    return;
  }
  void publishRemainingOpenBotLiveActivity(remaining).catch(() => undefined);
}
