import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { getMessages, msg } from "gt-react-native";

import { writeFileAtomically } from "../../lib/atomic-file";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { workspaceConnections } from "../../state/workspace";
import { syncOpenBotLiveActivity } from "../agent-awareness/openbotLiveActivity";
import {
  createOpenBotChannelOutboxManager,
  type EnqueueOpenBotChannelMessageInput,
  type OpenBotChannelOutboxStorage,
  type QueuedOpenBotChannelMessage,
} from "./openbotChannelOutboxCore";

export * from "./openbotChannelOutboxCore";

const OUTBOX_DIRECTORY = "openbot-channel-outbox";
const OUTBOX_FILE_NAME = "outbox.json";

async function getOutboxFile() {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, OUTBOX_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return new File(directory, OUTBOX_FILE_NAME);
}

const expoOpenBotChannelOutboxStorage: OpenBotChannelOutboxStorage = {
  load: async () => {
    const file = await getOutboxFile();
    if (!file.exists) return undefined;
    return file.text();
  },
  save: async (serialized) => {
    const file = await getOutboxFile();
    await writeFileAtomically(file, serialized);
  },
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
  storage: expoOpenBotChannelOutboxStorage,
  isEnvironmentConnected: isOpenBotEnvironmentConnected,
  randomId: uuidv4,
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
  describeError: async (error) => {
    const m = await getMessages();
    return errorDisplayMessage(error, m) ?? m(msg("Could not send the message."));
  },
  onDelivered: (message) => {
    void getMessages().then((m) =>
      syncOpenBotLiveActivity({
        environmentId: message.environmentId,
        kind: "channel",
        targetId: message.channelId,
        targetName: message.channelName,
        statusText: m(msg`Working in #${{ channel: message.channelName }}`),
        phase: "starting",
      }),
    );
  },
});

let connectionSubscriptionStarted = false;

export function startOpenBotChannelOutbox(): Promise<void> {
  if (!connectionSubscriptionStarted) {
    connectionSubscriptionStarted = true;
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
