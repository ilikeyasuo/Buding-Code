import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";

import { clearWhenEnvironmentRemoved } from "../../connection/environmentOwnedData.ts";
import { m as mNow } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { workspaceConnections } from "../../state/threadList.ts";
import { syncOpenBotLiveActivity } from "../notifications/openbotLiveActivity.ts";
import {
  createOpenBotChannelOutboxManager,
  type EnqueueOpenBotChannelMessageInput,
  type OpenBotChannelOutboxStorage,
  type QueuedOpenBotChannelMessage,
} from "./openbotChannelOutboxCore.ts";

export * from "./openbotChannelOutboxCore.ts";

const OUTBOX_FILE = "openbot-channel-outbox.json";

const nitroOpenBotChannelOutboxStorage: OpenBotChannelOutboxStorage = {
  load: () => t3Platform().readCacheFile(OUTBOX_FILE),
  save: (serialized) => t3Platform().writeCacheFile(OUTBOX_FILE, serialized),
};

function readConnectedEnvironmentIds(): ReadonlySet<EnvironmentId> {
  return new Set(
    appAtomRegistry
      .get(workspaceConnections.environmentsAtom)
      .filter((environment) => environment.connectionState === "connected")
      .map((environment) => environment.environmentId),
  );
}

export function isOpenBotEnvironmentConnected(environmentId: EnvironmentId): boolean {
  return readConnectedEnvironmentIds().has(environmentId);
}

export const openbotChannelOutboxManager = createOpenBotChannelOutboxManager({
  registry: appAtomRegistry,
  storage: nitroOpenBotChannelOutboxStorage,
  isEnvironmentConnected: isOpenBotEnvironmentConnected,
  deliver: async (message) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.sendOpenBotChannelMessage,
      {
        environmentId: message.environmentId,
        input: {
          channelId: message.channelId,
          text: message.text,
          recipientAgentId: message.recipientAgentId,
          replyToMessageId: message.replyToMessageId,
          attachments: message.attachments,
        },
      },
    );
    if (result._tag === "Success") return;
    if (isAtomCommandInterrupted(result)) {
      throw new Error("Connection closed while sending.");
    }
    throw squashAtomCommandFailure(result);
  },
  describeError: (error) =>
    errorDisplayMessage(error, mNow) ?? mNow(msg("Could not send the message.")),
  onDelivered: (message) => {
    void syncOpenBotLiveActivity({
      environmentId: message.environmentId,
      kind: "channel",
      targetId: message.channelId,
      targetName: message.channelName,
      statusText: mNow(msg`Working in #${{ channel: message.channelName }}`),
      phase: "starting",
    });
  },
});

let subscriptionsStarted = false;

export function startOpenBotChannelOutbox(): Promise<void> {
  if (!subscriptionsStarted) {
    subscriptionsStarted = true;
    appAtomRegistry.subscribe(
      workspaceConnections.environmentsAtom,
      (environments) => {
        openbotChannelOutboxManager.syncConnectedEnvironments(
          new Set(
            environments
              .filter((environment) => environment.connectionState === "connected")
              .map((environment) => environment.environmentId),
          ),
        );
      },
      { immediate: true },
    );
    clearWhenEnvironmentRemoved((environmentId) => {
      openbotChannelOutboxManager.clearEnvironment(environmentId);
    });
  }
  return openbotChannelOutboxManager.start();
}

export function enqueueOpenBotChannelMessage(
  input: EnqueueOpenBotChannelMessageInput,
): QueuedOpenBotChannelMessage {
  void startOpenBotChannelOutbox();
  return openbotChannelOutboxManager.enqueue(input);
}

export function retryOpenBotChannelMessage(clientMessageId: string): void {
  void startOpenBotChannelOutbox();
  openbotChannelOutboxManager.retry(clientMessageId);
}

export function discardOpenBotChannelMessage(clientMessageId: string): void {
  openbotChannelOutboxManager.discard(clientMessageId);
}

export function useOpenBotChannelOutbox(
  environmentId: EnvironmentId,
  channelId: string,
): ReadonlyArray<QueuedOpenBotChannelMessage> {
  return useAtomValue(openbotChannelOutboxManager.channelMessagesAtom(environmentId, channelId));
}
