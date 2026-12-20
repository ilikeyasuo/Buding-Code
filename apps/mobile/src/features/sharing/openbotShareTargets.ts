import { StackActions } from "@react-navigation/native";
import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import { runAtomCommand, atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { ChatAttachment, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult } from "effect/reactivity";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { uploadComposerAttachment } from "../../lib/attachmentUpload";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { selectWorkspaceDetail } from "../layout/workspace/workspace-detail-selection";
import {
  selectIncomingShareAttachmentsForServer,
  type IncomingShareDraft,
} from "./incoming-share-model";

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

export async function deliverIncomingShareToOpenBotTarget(
  share: IncomingShareDraft,
  target: OpenBotShareTarget,
  consumeShare: (shareId: string) => Promise<void>,
): Promise<boolean> {
  const m = await getMessages();
  if (target.kind === "channel") {
    const serverConfig = appAtomRegistry.get(
      serverEnvironment.configValueAtom(target.environmentId),
    );
    const selected = selectIncomingShareAttachmentsForServer(
      { attachments: share.attachments, serverConfig },
      m,
    );
    const warnings = selected.status === "ready" ? selected.warnings : [];
    const attachmentsToUpload = selected.status === "ready" ? selected.attachments : [];
    if (warnings.length > 0) {
      Dialog.alert(m(msg("Some shared content was skipped")), warnings.join("\n"));
    }

    const uploaded: ChatAttachment[] = [];
    for (const attachment of attachmentsToUpload) {
      try {
        const id = await Effect.runPromise(
          uploadComposerAttachment(target.environmentId, attachment),
        );
        uploaded.push(
          attachment.type === "image"
            ? {
                type: "image",
                id,
                name: attachment.name,
                mimeType: attachment.mimeType,
                sizeBytes: attachment.sizeBytes,
              }
            : {
                type: "file",
                id,
                name: attachment.name,
                mimeType: attachment.mimeType,
                sizeBytes: attachment.sizeBytes,
              },
        );
      } catch (error) {
        Dialog.alert(
          m(msg("Could not send shared content")),
          error instanceof Error ? error.message : m(msg("Upload failed.")),
        );
        return false;
      }
    }

    const text = share.text.trim();
    if (text.length > 0 || uploaded.length > 0) {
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
            attachments: uploaded,
          },
        },
        { reportFailure: false },
      );
      if (outcome._tag === "Failure") {
        Dialog.alert(
          m(msg("Could not send shared content")),
          atomCommandFailureMessage(outcome, m),
        );
        return false;
      }
    }

    await consumeShare(share.id);
    if (rootNavigationRef.isReady()) {
      rootNavigationRef.dispatch(
        StackActions.push("SettingsOpenBotChannel", {
          environmentId: target.environmentId,
          channelId: target.channelId,
        }),
      );
    }
    return true;
  }

  if (target.projectId !== null) {
    if (rootNavigationRef.isReady()) {
      rootNavigationRef.dispatch(
        selectWorkspaceDetail({
          name: "Thread",
          params: {
            draft: {
              requestId: uuidv4(),
              environmentId: String(target.environmentId),
              projectId: String(target.projectId),
              title: target.name,
              incomingShareId: share.id,
            },
          },
        }),
      );
    }
    return true;
  }

  if (rootNavigationRef.isReady()) {
    rootNavigationRef.dispatch(
      StackActions.push("SettingsOpenBotBot", {
        environmentId: target.environmentId,
        botId: target.botId,
      }),
    );
  }
  return true;
}
