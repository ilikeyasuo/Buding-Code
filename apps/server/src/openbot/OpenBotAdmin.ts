// What the person does with channels, as service calls the CLI and, later, clients reach over
// T3's tools. Single user: the person is always the local owner.
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { Bot } from "./BotRegistry.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

export const LOCAL_PERSON = { id: "local", name: "You" } as const;

type Channels = OpenBotChannels["Service"];

const slug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "") || "bot";

export const addBot = Effect.fn("OpenBotAdmin.addBot")(function* (
  channels: Channels,
  input: {
    readonly name: string;
    readonly title?: string | undefined;
    readonly projectId: string;
    readonly providerInstanceId: string;
    readonly model: string;
    readonly runtimeMode?: string | undefined;
  },
) {
  const bot: Bot = {
    id: `bot-${slug(input.name)}`,
    name: input.name.trim(),
    title: input.title?.trim() ?? "",
    avatar: null,
    providerInstanceId: input.providerInstanceId,
    model: input.model,
    options: null,
    projectId: input.projectId,
    runtimeMode: input.runtimeMode ?? "full-access",
  };
  yield* Effect.sync(() => channels.bots.upsert(bot));
  return bot;
});

export const createChannel = Effect.fn("OpenBotAdmin.createChannel")(function* (
  channels: Channels,
  input: {
    readonly name: string;
    readonly memberIds: ReadonlyArray<string>;
    readonly leadId: string;
    readonly instructions?: string | undefined;
  },
) {
  const random = yield* SecureRandom.SecureRandom;
  const channelId = `channel-${yield* random.uuidV4()}`;
  const channel = yield* channels.service.command(
    {
      type: "save",
      operationId: yield* random.uuidV4(),
      channelId,
      draft: {
        name: input.name,
        title: input.name,
        instructions: input.instructions ?? "",
        members: input.memberIds.map((agentId) => ({ agentId })),
        leadAgentId: input.leadId,
      },
    },
    LOCAL_PERSON,
  );
  return channel ?? channels.service.store.get(channelId);
});

export const sendToChannel = Effect.fn("OpenBotAdmin.sendToChannel")(function* (
  channels: Channels,
  channelId: string,
  text: string,
) {
  const random = yield* SecureRandom.SecureRandom;
  yield* channels.service.command(
    {
      type: "send",
      operationId: yield* random.uuidV4(),
      channelId,
      text,
      recipientAgentId: null,
      replyToMessageId: null,
      attachmentDraftIds: [],
    },
    LOCAL_PERSON,
  );
});

export interface ChannelView {
  readonly id: string;
  readonly name: string;
  readonly messages: ReadonlyArray<{
    readonly author: string;
    readonly text: string;
    readonly status: string;
  }>;
  readonly tasks: ReadonlyArray<{ readonly id: string; readonly state: string }>;
}

export const showChannel = (channels: Channels, channelId: string): ChannelView => {
  const { store } = channels.service;
  const channel = store.get(channelId);
  return {
    id: channel.id,
    name: channel.name,
    messages: store.messages(channelId).map((entry) => ({
      author: entry.author.name,
      text: entry.message.text,
      status: entry.message.status,
    })),
    tasks: store.tasks(channelId).map((task) => ({ id: task.id, state: task.state })),
  };
};

/** How `t3 openbot show` prints a channel: one line per message, then open tasks. */
export const channelLines = (view: ChannelView): ReadonlyArray<string> => [
  `#${view.name}  (${view.id})`,
  ...view.messages.map(
    (message) =>
      `${message.author}: ${message.text}${message.status === "completed" ? "" : `  [${message.status}]`}`,
  ),
  ...view.tasks
    .filter((task) => task.state !== "completed")
    .map((task) => `  task ${task.id}: ${task.state}`),
];
