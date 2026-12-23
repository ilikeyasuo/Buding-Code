import type { EnvironmentId } from "@t3tools/contracts";
import { Platform } from "nitro-ui-core";

import { m } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import {
  AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
  agentActivityText,
  type AgentActivityRowProps,
} from "../../widgets/agentActivityWidgetTimeline.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  isKnownHiddenOpenBotAgent,
  openbotNotificationFilterAtom,
  shouldNotifyForOpenBotAgent,
} from "../openbot/openbotNotificationFilter.ts";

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

const activeOpenBotEntries = new Map<string, AgentActivityRowProps>();

function entryKey(input: Pick<OpenBotLiveActivityInput, "environmentId" | "kind" | "targetId">) {
  return `${input.environmentId}:${input.kind}:${input.targetId}`;
}

export function openbotLiveActivityDeepLink(
  environmentId: string,
  kind: "channel" | "bot" | "voice",
  targetId: string,
  targetKind?: "channel" | "bot",
): string {
  const segment = kind === "bot" || (kind === "voice" && targetKind === "bot") ? "bot" : "channel";
  return `/settings/bots/${segment}/${encodeURIComponent(environmentId)}/${encodeURIComponent(targetId)}`;
}

export function buildOpenBotLiveActivityRow(
  input: OpenBotLiveActivityInput,
  nowIso: string,
): AgentActivityRowProps {
  const resolvedTargetKind =
    input.targetKind ?? (input.kind === "voice" && Boolean(input.botName) ? "bot" : undefined);
  return {
    environmentId: input.environmentId,
    threadId: `openbot:${input.kind}:${input.targetId}`,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- product brand name
    projectTitle: input.kind === "voice" ? "OpenBot Voice" : "OpenBot",
    threadTitle: input.kind === "channel" ? `#${input.targetName}` : input.targetName,
    modelTitle: input.botName ?? "",
    phase: input.phase,
    status: input.statusText,
    updatedAt: nowIso,
    deepLink: openbotLiveActivityDeepLink(
      input.environmentId,
      input.kind,
      input.targetId,
      resolvedTargetKind,
    ),
  };
}

export function getActiveOpenBotLiveActivityRows(): ReadonlyArray<AgentActivityRowProps> {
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
      !shouldNotifyForOpenBotAgent(
        appAtomRegistry.get(openbotNotificationFilterAtom),
        input.environmentId,
        input.targetId,
        hidden,
      )
    ) {
      return;
    }
    activeOpenBotEntries.set(key, buildOpenBotLiveActivityRow(input, nowIso));
  }

  if (
    (Platform.OS !== "ios" && Platform.OS !== "android") ||
    readPreferences().liveActivitiesEnabled === false
  ) {
    return;
  }

  const items = [...activeOpenBotEntries.values()];
  try {
    const platform = t3Platform();
    const activeIds = platform.getActiveAgentLiveActivityIds();
    if (items.length === 0) {
      for (const activityId of activeIds) {
        await platform.endAgentLiveActivity(activityId);
      }
      return;
    }

    const staleDateMs = Date.now() + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS;
    const payload = {
      text: agentActivityText(items.length, m),
      title: "Bud Code",
      subtitle: items[0]!.status,
      activeCount: items.length,
      updatedAt: nowIso,
      activities: items,
    };
    const serialized = JSON.stringify(payload);
    if (activeIds.length > 0) {
      await platform.updateAgentLiveActivity(activeIds[0]!, serialized, staleDateMs);
    } else {
      await platform.startAgentLiveActivity(serialized, staleDateMs);
    }
  } catch {
    // Non-fatal if Live Activities are disabled or unsupported.
  }
}

export function clearOpenBotLiveActivityTarget(
  environmentId: EnvironmentId,
  kind: "channel" | "bot" | "voice",
  targetId: string,
): void {
  const removed = activeOpenBotEntries.delete(entryKey({ environmentId, kind, targetId }));
  if (!removed) return;
  if (Platform.OS !== "ios" && Platform.OS !== "android") return;
  try {
    const platform = t3Platform();
    const activeIds = platform.getActiveAgentLiveActivityIds();
    const remaining = [...activeOpenBotEntries.values()];
    if (remaining.length === 0) {
      for (const activityId of activeIds) {
        void platform.endAgentLiveActivity(activityId).catch(() => undefined);
      }
      return;
    }
    if (activeIds.length > 0 && readPreferences().liveActivitiesEnabled !== false) {
      const nowIso = new Date().toISOString();
      const staleDateMs = Date.now() + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS;
      const payload = {
        text: agentActivityText(remaining.length, m),
        title: "Bud Code",
        subtitle: remaining[0]!.status,
        activeCount: remaining.length,
        updatedAt: nowIso,
        activities: remaining,
      };
      void platform
        .updateAgentLiveActivity(activeIds[0]!, JSON.stringify(payload), staleDateMs)
        .catch(() => undefined);
    }
  } catch {
    // Non-fatal if Live Activities are disabled or unsupported.
  }
}
