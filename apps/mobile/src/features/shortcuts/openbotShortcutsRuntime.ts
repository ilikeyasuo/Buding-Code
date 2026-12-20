import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import type { Action } from "expo-quick-actions";
import { getMessages, msg } from "gt-react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { openbotShortcutHref, type OpenBotShortcutTarget } from "./appShortcuts";

export type OpenBotShortcutIntent =
  | {
      readonly action: "openChannel";
      readonly environmentId: EnvironmentId;
      readonly channelId: string;
    }
  | {
      readonly action: "openBot";
      readonly environmentId: EnvironmentId;
      readonly botId: string;
    }
  | {
      readonly action: "sendChannelMessage";
      readonly environmentId: EnvironmentId;
      readonly channelId: string;
      readonly text: string;
      readonly recipientAgentId?: string | null;
    }
  | {
      readonly action: "startVoice";
      readonly environmentId: EnvironmentId;
      readonly channelId?: string;
      readonly botId?: string;
    };

export const pendingOpenBotVoiceLaunchAtom = Atom.make<{
  readonly environmentId: EnvironmentId;
  readonly channelId?: string;
  readonly botId?: string;
  readonly requestedAt: number;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile:pending-openbot-voice-launch"));

export function readOpenBotShortcutTargets(): ReadonlyArray<OpenBotShortcutTarget> {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const targets: OpenBotShortcutTarget[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const channels = appAtomRegistry.get(
      serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
    );
    if (AsyncResult.isSuccess(channels)) {
      for (const channel of channels.value.channels) {
        if (channel.archived) continue;
        targets.push({ kind: "channel", environmentId, id: channel.id, title: channel.name });
        if (targets.length >= 2) return targets;
      }
    }
    const bots = appAtomRegistry.get(
      serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    );
    if (AsyncResult.isSuccess(bots)) {
      for (const bot of bots.value.bots) {
        if (bot.hiddenAt != null) continue;
        targets.push({ kind: "bot", environmentId, id: bot.id, title: bot.name });
        if (targets.length >= 2) return targets;
      }
    }
  }
  return targets;
}

export async function runOpenBotShortcutIntent(
  intent: OpenBotShortcutIntent,
  navigate: (href: string) => void,
): Promise<{ readonly ok: boolean; readonly message?: string }> {
  const m = await getMessages();
  switch (intent.action) {
    case "openChannel":
      navigate(
        openbotShortcutHref({
          kind: "channel",
          environmentId: intent.environmentId,
          id: intent.channelId,
          title: "",
        }),
      );
      return { ok: true };
    case "openBot":
      navigate(
        openbotShortcutHref({
          kind: "bot",
          environmentId: intent.environmentId,
          id: intent.botId,
          title: "",
        }),
      );
      return { ok: true };
    case "sendChannelMessage": {
      const text = intent.text.trim();
      if (text.length === 0) {
        return { ok: false, message: m(msg("Message text cannot be empty.")) };
      }
      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.sendOpenBotChannelMessage,
        {
          environmentId: intent.environmentId,
          input: {
            channelId: intent.channelId,
            text,
            recipientAgentId: intent.recipientAgentId ?? null,
            replyToMessageId: null,
            attachments: [],
          },
        },
        { reportFailure: false },
      );
      if (outcome._tag === "Failure") {
        return { ok: false, message: String(squashAtomCommandFailure(outcome)) };
      }
      navigate(
        openbotShortcutHref({
          kind: "channel",
          environmentId: intent.environmentId,
          id: intent.channelId,
          title: "",
        }),
      );
      return { ok: true, message: m(msg("Sent to OpenBot channel.")) };
    }
    case "startVoice": {
      appAtomRegistry.set(pendingOpenBotVoiceLaunchAtom, {
        environmentId: intent.environmentId,
        ...(intent.channelId ? { channelId: intent.channelId } : {}),
        ...(intent.botId ? { botId: intent.botId } : {}),
        requestedAt: Date.now(),
      });
      if (intent.channelId) {
        navigate(
          openbotShortcutHref({
            kind: "channel",
            environmentId: intent.environmentId,
            id: intent.channelId,
            title: "",
          }),
        );
      } else if (intent.botId) {
        navigate(
          openbotShortcutHref({
            kind: "bot",
            environmentId: intent.environmentId,
            id: intent.botId,
            title: "",
          }),
        );
      }
      return { ok: true, message: m(msg("Starting OpenBot voice.")) };
    }
  }
}

export function parseOpenBotShortcutAction(action: Action): OpenBotShortcutIntent | null {
  const params = action.params as Record<string, unknown> | undefined;
  const rawAction = typeof params?.openbotAction === "string" ? params.openbotAction : null;
  const rawEnv = typeof params?.environmentId === "string" ? params.environmentId.trim() : "";
  if (rawAction && rawEnv) {
    const environmentId = EnvironmentId.make(rawEnv);
    const channelId = typeof params?.channelId === "string" ? params.channelId.trim() : "";
    const botId = typeof params?.botId === "string" ? params.botId.trim() : "";
    if (rawAction === "openChannel" && channelId) {
      return { action: "openChannel", environmentId, channelId };
    }
    if (rawAction === "openBot" && botId) {
      return { action: "openBot", environmentId, botId };
    }
    if (rawAction === "sendChannelMessage" && channelId && typeof params?.text === "string") {
      return {
        action: "sendChannelMessage",
        environmentId,
        channelId,
        text: params.text,
        recipientAgentId:
          typeof params.recipientAgentId === "string" ? params.recipientAgentId : null,
      };
    }
    if (rawAction === "startVoice" && (channelId || botId)) {
      return {
        action: "startVoice",
        environmentId,
        ...(channelId ? { channelId } : {}),
        ...(botId ? { botId } : {}),
      };
    }
  }

  const href = typeof params?.href === "string" ? params.href : null;
  if (!href) return null;
  const match = /^\/settings\/bots\/(channel|bot)\/([^/?#]+)\/([^/?#]+)(\?.*)?$/.exec(href);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  try {
    const environmentId = EnvironmentId.make(decodeURIComponent(match[2]));
    const targetId = decodeURIComponent(match[3]);
    const query = match[4] ? new URLSearchParams(match[4].slice(1)) : null;
    if (query?.get("voice") === "1") {
      return match[1] === "channel"
        ? { action: "startVoice", environmentId, channelId: targetId }
        : { action: "startVoice", environmentId, botId: targetId };
    }
    return match[1] === "channel"
      ? { action: "openChannel", environmentId, channelId: targetId }
      : { action: "openBot", environmentId, botId: targetId };
  } catch {
    return null;
  }
}

export function handleOpenBotShortcutAction(
  action: Action,
  navigate: (href: string) => void,
): boolean {
  const intent = parseOpenBotShortcutAction(action);
  if (intent === null) return false;
  void runOpenBotShortcutIntent(intent, navigate);
  return true;
}
