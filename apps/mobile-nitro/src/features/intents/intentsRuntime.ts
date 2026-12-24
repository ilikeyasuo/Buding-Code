import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { m } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { startNewChat } from "../../state/newChat.ts";
import { readThreadCanSteer } from "../../state/threadRun.ts";
import { waitForProject } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import {
  environmentProjects,
  environmentThreadDetails,
  environmentThreadShells,
  sendMessage,
} from "../../state/threads.ts";
import { buildIntentCatalog, type IntentCatalogSource } from "./intentCatalog.ts";

const CATALOG_PUBLISH_DELAY_MS = 1_000;

export interface PendingOpenBotVoiceLaunch {
  readonly environmentId: EnvironmentId;
  readonly channelId?: string;
  readonly botId?: string;
  readonly requestedAt: number;
}

export const pendingOpenBotVoiceLaunchAtom = Atom.make<PendingOpenBotVoiceLaunch | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:pending-openbot-voice-launch"),
);

type ThreadRef = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

const catalogSourceAtom = Atom.make((get): IntentCatalogSource => {
  const labels = new Map<EnvironmentId, string>();
  const scheduledTasks: Array<IntentCatalogSource["scheduledTasks"][number]> = [];
  const openbotBots: Array<NonNullable<IntentCatalogSource["openbotBots"]>[number]> = [];
  const openbotChannels: Array<NonNullable<IntentCatalogSource["openbotChannels"]>[number]> = [];
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    labels.set(environmentId, presentation.entry.target.label);
    if (presentation.connection.phase !== "connected") continue;
    const tasks = get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }));
    if (AsyncResult.isSuccess(tasks)) {
      for (const task of tasks.value.tasks) {
        scheduledTasks.push({ environmentId, id: task.id, title: task.title });
      }
    }
    const bots = get(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
    if (AsyncResult.isSuccess(bots)) {
      for (const bot of bots.value.bots) {
        openbotBots.push({
          environmentId,
          id: bot.id,
          name: bot.name,
          hidden: bot.hiddenAt != null,
        });
      }
    }
    const channels = get(serverEnvironment.openbotChannelsLive({ environmentId, input: {} }));
    if (AsyncResult.isSuccess(channels)) {
      for (const channel of channels.value.channels) {
        openbotChannels.push({
          environmentId,
          id: channel.id,
          name: channel.name,
          title: channel.title,
          archived: channel.archived,
        });
      }
    }
  }
  return {
    labels,
    threads: get(environmentThreadShells.threadShellsAtom),
    projects: get(environmentProjects.projectsAtom),
    scheduledTasks,
    openbotBots,
    openbotChannels,
  };
}).pipe(Atom.withLabel("nitro:intent-catalog-source"));

const IntentRequest = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("openThread"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    action: Schema.Literal("sendMessage"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    text: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("newChat"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    text: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("runScheduledTask"),
    environmentId: EnvironmentId,
    taskId: ScheduledTaskId,
  }),
  Schema.Struct({
    action: Schema.Literal("openOpenBotChannel"),
    environmentId: EnvironmentId,
    channelId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("openOpenBotBot"),
    environmentId: EnvironmentId,
    botId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("sendOpenBotChannelMessage"),
    environmentId: EnvironmentId,
    channelId: Schema.NonEmptyString,
    text: Schema.String,
    recipientAgentId: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  }),
  Schema.Struct({
    action: Schema.Literal("startOpenBotVoice"),
    environmentId: EnvironmentId,
    channelId: Schema.optionalKey(Schema.NonEmptyString),
    botId: Schema.optionalKey(Schema.NonEmptyString),
  }),
]);
type IntentRequest = typeof IntentRequest.Type;
const decodeEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      expiresAt: Schema.optionalKey(Schema.Finite),
      request: IntentRequest,
    }),
  ),
);

interface Reply {
  readonly ok: boolean;
  readonly message?: string;
}

/** Resolves once `atom` holds a value; a cold launch has none until its environment loads. */
function waitForValue<A>(atom: Atom.Atom<A | null>, timeoutMs = 15_000): Promise<A | null> {
  const current = appAtomRegistry.get(atom);
  if (current !== null) return Promise.resolve(current);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      resolve(null);
    }, timeoutMs);
    const unsubscribe = appAtomRegistry.subscribe(atom, (value) => {
      if (value === null) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(value);
    });
  });
}

const threadTitle = (ref: ThreadRef) =>
  appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))?.title ?? "";

// Waiting on a thread or project can outlast the system's patience; a late mutation would run
// after Siri or Shortcuts reported failure, and a retry would run it twice.
const expiredReply = (): Reply => ({
  ok: false,
  message: m(msg("That took too long, so Bud Code didn't do it. Try again.")),
});

async function perform(request: IntentRequest, expiresAt: number | undefined): Promise<Reply> {
  const expired = () => expiresAt !== undefined && Date.now() >= expiresAt;
  switch (request.action) {
    case "openThread": {
      openAppLink({ kind: "thread", ...request });
      return { ok: true };
    }
    case "sendMessage": {
      const ref = { environmentId: request.environmentId, threadId: request.threadId };
      openAppLink({ kind: "thread", ...ref });
      if ((await waitForValue(environmentThreadDetails.threadAtom(ref))) === null) {
        return {
          ok: false,
          message: m(msg("That thread didn't load. Check that its environment is connected.")),
        };
      }
      if (expired()) return expiredReply();
      const outcome = await sendMessage({
        ...ref,
        text: request.text,
        canSteer: readThreadCanSteer(ref),
      });
      if (outcome?._tag === "Failure") {
        return { ok: false, message: String(squashAtomCommandFailure(outcome)) };
      }
      return { ok: true, message: m(msg`Sent to ${{ title: threadTitle(ref) }}.`) };
    }
    case "newChat": {
      const [project, config] = await Promise.all([
        waitForProject(request),
        waitForValue(serverEnvironment.configValueAtom(request.environmentId)),
      ]);
      if (project === null || config === null) {
        return {
          ok: false,
          message: m(msg("That project didn't load. Check that its environment is connected.")),
        };
      }
      // The composer reads the project's refs first; without them a non-Git project could get
      // its default worktree mode.
      const refs = await waitForValue(
        Atom.map(
          vcsEnvironment.listRefs({
            environmentId: request.environmentId,
            input: { cwd: project.workspaceRoot, limit: 100 },
          }),
          (result) => (AsyncResult.isSuccess(result) ? result.value : null),
        ),
      );
      // Like the composer, don't guess the workspace mode without the branches.
      if (refs === null) {
        return {
          ok: false,
          message: m(msg("Bud Code couldn't read the project's branches. Try again.")),
        };
      }
      if (expired()) return expiredReply();
      const threadId = ThreadId.make(randomUUID());
      const started = await startNewChat({
        draft: {
          threadId,
          environmentId: request.environmentId,
          projectId: request.projectId,
          workspaceMode: null,
          baseBranch: null,
          startFromOrigin: null,
          repositories: null,
        },
        messageId: MessageId.make(randomUUID()),
        text: request.text,
        attachments: [],
        currentBranch: refs.refs.find((branch) => !branch.isRemote && branch.current)?.name ?? null,
        isGitRepo: refs.isRepo,
        // As in the composer before it lists the folders: the server plans the worktree.
        tracksGitRepositories: (project.trackedFolders?.length ?? 0) > 0,
      });
      if (started.failure !== null) return { ok: false, message: started.failure };
      if (!started.queued)
        openAppLink({ kind: "thread", environmentId: request.environmentId, threadId });
      return {
        ok: true,
        message: started.queued
          ? m(
              msg`Saved a chat in ${{ project: project.title }}. It starts when the environment connects.`,
            )
          : m(msg`Started a chat in ${{ project: project.title }}.`),
      };
    }
    case "runScheduledTask": {
      if (expired()) return expiredReply();
      const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.runScheduledTaskNow, {
        environmentId: request.environmentId,
        input: { id: request.taskId },
      });
      if (outcome._tag === "Failure") {
        return { ok: false, message: String(squashAtomCommandFailure(outcome)) };
      }
      return { ok: true, message: m(msg`Started ${{ title: outcome.value.task.title }}.`) };
    }
    case "openOpenBotChannel": {
      openAppLink({
        kind: "openbot-channel",
        environmentId: request.environmentId,
        channelId: request.channelId,
      });
      return { ok: true };
    }
    case "openOpenBotBot": {
      openAppLink({
        kind: "openbot-bot",
        environmentId: request.environmentId,
        botId: request.botId,
      });
      return { ok: true };
    }
    case "sendOpenBotChannelMessage": {
      if (expired()) return expiredReply();
      const text = request.text.trim();
      if (text.length === 0) {
        return { ok: false, message: m(msg("Message text cannot be empty.")) };
      }
      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.sendOpenBotChannelMessage,
        {
          environmentId: request.environmentId,
          input: {
            channelId: request.channelId,
            text,
            recipientAgentId: request.recipientAgentId ?? null,
            replyToMessageId: null,
            attachments: [],
          },
        },
        { reportFailure: false },
      );
      if (outcome._tag === "Failure") {
        return { ok: false, message: String(squashAtomCommandFailure(outcome)) };
      }
      openAppLink({
        kind: "openbot-channel",
        environmentId: request.environmentId,
        channelId: request.channelId,
      });
      return { ok: true, message: m(msg("Sent to OpenBot channel.")) };
    }
    case "startOpenBotVoice": {
      appAtomRegistry.set(pendingOpenBotVoiceLaunchAtom, {
        environmentId: request.environmentId,
        ...(request.channelId ? { channelId: request.channelId } : {}),
        ...(request.botId ? { botId: request.botId } : {}),
        requestedAt: Date.now(),
      });
      if (request.channelId) {
        openAppLink({
          kind: "openbot-channel",
          environmentId: request.environmentId,
          channelId: request.channelId,
        });
      } else if (request.botId) {
        openAppLink({
          kind: "openbot-bot",
          environmentId: request.environmentId,
          botId: request.botId,
        });
      }
      return { ok: true, message: m(msg("Starting OpenBot voice.")) };
    }
  }
}

/**
 * Answers App Intents (iOS) and Home Screen widget buttons (both platforms), and publishes the
 * iOS intent pickers' catalog.
 */
export function installAppIntents(): () => void {
  const platform = t3Platform();
  platform.setIntentListener((envelopeJson) => {
    const envelope = decodeEnvelope(envelopeJson);
    if (envelope._tag === "None") return;
    const { id, expiresAt, request } = envelope.value;
    void perform(request, expiresAt)
      .catch(() => ({ ok: false, message: m(msg("Bud Code couldn't do that.")) }))
      .then((reply) => platform.resolveIntent(id, JSON.stringify(reply)));
  });

  if (Platform.OS !== "ios") return () => platform.setIntentListener(undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastJson: string | undefined;
  const publish = () => {
    timer = undefined;
    const { updatedAt: _ignored, ...catalog } = buildIntentCatalog(
      appAtomRegistry.get(catalogSourceAtom),
      new Date(),
    );
    // Only content changes count; the timestamp alone would republish on every tick.
    const json = JSON.stringify(catalog);
    if (json === lastJson) return;
    lastJson = json;
    platform.setIntentCatalog(JSON.stringify({ ...catalog, updatedAt: new Date().toISOString() }));
  };
  const unsubscribe = appAtomRegistry.subscribe(catalogSourceAtom, () => {
    timer ??= setTimeout(publish, CATALOG_PUBLISH_DELAY_MS);
  });
  timer = setTimeout(publish, CATALOG_PUBLISH_DELAY_MS);

  return () => {
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
    platform.setIntentListener(undefined);
  };
}
