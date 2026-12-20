import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import { runAtomCommand, atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type {
  ChatAttachment,
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { openAppLink, openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import {
  addSharedAttachmentFiles,
  clearDraftAttachments,
  readDraftAttachments,
  uploadAttachmentsForSend,
} from "../../state/composerAttachments.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { beginNewChat, newChatDraftAtom, updateNewChat } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { showAlert } from "../../ui/uikit.ts";
import type { ParsedIncomingShare } from "./incomingShareModel.ts";

export type OpenBotShareTarget =
  | {
      readonly kind: "channel";
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly channelId: string;
      readonly name: string;
      readonly title: string;
    }
  | {
      readonly kind: "bot";
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly botId: string;
      readonly name: string;
      readonly projectId: ProjectId | null;
      readonly threadId: ThreadId | null;
    };

export function formatOpenBotShareTargetTitle(
  target: OpenBotShareTarget,
  includeEnvironment: boolean,
): string {
  const base = target.kind === "channel" ? `#${target.name}` : `@${target.name}`;
  return includeEnvironment ? `${base} · ${target.environmentLabel}` : base;
}

export function collectOpenBotShareTargets(): ReadonlyArray<OpenBotShareTarget> {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const shells = appAtomRegistry.get(environmentThreadShells.quietThreadShellsAtom);
  const directThreads = openBotDirectThreads(shells);
  const targets: OpenBotShareTarget[] = [];

  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase !== "connected") continue;
    const environmentLabel = presentation.entry.target.label;

    const channelsResult = appAtomRegistry.get(
      serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
    );
    if (AsyncResult.isSuccess(channelsResult)) {
      for (const channel of channelsResult.value.channels) {
        if (channel.archived) continue;
        targets.push({
          kind: "channel",
          environmentId,
          environmentLabel,
          channelId: channel.id,
          name: channel.name,
          title: channel.title,
        });
      }
    }

    const botsResult = appAtomRegistry.get(
      serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    );
    if (AsyncResult.isSuccess(botsResult)) {
      for (const bot of botsResult.value.bots) {
        if (bot.hiddenAt != null) continue;
        const latestDm = directThreads(environmentId, bot)[0] ?? null;
        targets.push({
          kind: "bot",
          environmentId,
          environmentLabel,
          botId: bot.id,
          name: bot.name,
          projectId: bot.projectId ?? null,
          threadId: latestDm?.id ?? null,
        });
      }
    }
  }

  return targets;
}

export async function deliverShareToOpenBotTarget(
  share: ParsedIncomingShare,
  target: OpenBotShareTarget,
  applyShareToThread: (share: ParsedIncomingShare, ref: ScopedThreadRef) => Promise<void>,
): Promise<boolean> {
  if (target.kind === "channel") {
    const tempDraftKey = `openbot-share:${target.environmentId}:${target.channelId}`;
    let attachments: ReadonlyArray<ChatAttachment> = [];
    try {
      if (share.fileURLs.length > 0) {
        const { warnings } = await addSharedAttachmentFiles({
          key: tempDraftKey,
          environmentId: target.environmentId,
          fileURLs: share.fileURLs,
        });
        if (warnings.length > 0) {
          void showAlert(m(msg("Some shared content was skipped")), warnings.join("\n"));
        }
        const staged = readDraftAttachments(tempDraftKey);
        if (staged.length > 0) {
          const uploaded = await uploadAttachmentsForSend(target.environmentId, staged);
          if (uploaded._tag === "Failed") {
            void showAlert(m(msg("Could not send shared content")), uploaded.message);
            return false;
          }
          attachments = uploaded.references;
        }
      }

      const text = share.text.trim();
      if (text.length === 0 && attachments.length === 0) {
        openAppLink({
          kind: "openbot-channel",
          environmentId: target.environmentId,
          channelId: target.channelId,
        });
        return true;
      }

      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.sendOpenBotChannelMessage,
        {
          environmentId: target.environmentId,
          input: {
            channelId: target.channelId,
            text,
            recipientAgentId: null,
            replyToMessageId: null,
            attachments: [...attachments],
          },
        },
        { reportFailure: false },
      );
      if (outcome._tag === "Failure") {
        void showAlert(
          m(msg("Could not send shared content")),
          atomCommandFailureMessage(outcome, m),
        );
        return false;
      }
      openAppLink({
        kind: "openbot-channel",
        environmentId: target.environmentId,
        channelId: target.channelId,
      });
      return true;
    } finally {
      clearDraftAttachments(tempDraftKey, target.environmentId);
    }
  }

  if (target.threadId !== null) {
    const ref: ScopedThreadRef = {
      environmentId: target.environmentId,
      threadId: target.threadId,
    };
    openAppLink({ kind: "thread", ...ref });
    await applyShareToThread(share, ref);
    return true;
  }

  if (target.projectId !== null) {
    beginNewChat();
    updateNewChat({
      environmentId: target.environmentId,
      projectId: target.projectId,
    });
    const draft = appAtomRegistry.get(newChatDraftAtom);
    openNewChatWithDraft();
    if (draft !== null) {
      await applyShareToThread(share, {
        environmentId: target.environmentId,
        threadId: draft.threadId,
      });
    }
    return true;
  }

  openAppLink({
    kind: "openbot-bot",
    environmentId: target.environmentId,
    botId: target.botId,
  });
  return true;
}
