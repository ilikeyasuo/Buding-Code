// What the person does with bots: each is a T3 project in the Bots space whose root holds its
// AGENTS.md, running on that project's model and permissions. Its DMs are the project's threads.
import {
  CommandId,
  type ModelSelection,
  type OpenBotBot,
  OpenBotBotError,
  type OpenBotBotErrorReason,
  ProjectId,
  ProjectSpaceId,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  type AgentInstructionsFileFailed,
  type AgentInstructionsFileRefused,
  readAgentInstructionsFile,
  saveAgentInstructionsFile,
} from "@t3tools/openbot-vendor";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { Bot, BotProfile } from "./BotRegistry.ts";
import { seedBotWorkspace } from "./BotWorkspace.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";

const BOTS_SPACE_ID = ProjectSpaceId.make("openbot-bots");
const BOTS_SPACE_NAME = "Bots";

const failure = (reason: OpenBotBotErrorReason, message: string) =>
  new OpenBotBotError({ reason, message });
const failed = (message: string) => (cause: unknown) =>
  failure("failed", `${message}: ${cause instanceof Error ? cause.message : String(cause)}`);

/** T3 projects, as far as bots use them. */
export class BotProjects extends Context.Service<
  BotProjects,
  {
    readonly create: (input: {
      readonly workspaceRoot: string;
      readonly title: string;
    }) => Effect.Effect<ProjectId, OpenBotBotError>;
    readonly rename: (projectId: ProjectId, title: string) => Effect.Effect<void, OpenBotBotError>;
  }
>()("t3/openbot/OpenBotBots/BotProjects") {}

export const botProjectsLayer = Layer.effect(
  BotProjects,
  Effect.gen(function* () {
    const projects = yield* ProjectService;
    const random = yield* SecureRandom.SecureRandom;
    const commandId = Effect.suspend(() => random.uuidV4()).pipe(
      Effect.map((id) => CommandId.make(`openbot:${id}`)),
    );
    return BotProjects.of({
      create: Effect.fn("BotProjects.create")(function* (input) {
        const id = yield* commandId;
        const project = yield* projects
          .create({
            ...input,
            createWorkspaceRootIfMissing: true,
            commandId: id,
            projectId: ProjectId.make(id),
          })
          .pipe(Effect.mapError(failed("Could not create the bot's project")));
        return project.id;
      }),
      rename: Effect.fn("BotProjects.rename")(function* (projectId, title) {
        yield* projects
          .update({ commandId: yield* commandId, projectId, title })
          .pipe(Effect.mapError(failed("Could not rename the bot's project")));
      }),
    });
  }),
).pipe(Layer.provide(SecureRandom.layerWebCrypto));

export class OpenBotBots extends Context.Service<
  OpenBotBots,
  {
    readonly list: () => ReadonlyArray<OpenBotBot>;
    /** The list now, then again whenever a bot or the settings it runs on change. */
    readonly changes: Stream.Stream<ReadonlyArray<OpenBotBot>>;
    readonly create: (input: {
      readonly name: string;
      readonly title?: string | undefined;
      readonly modelSelection?: ModelSelection | undefined;
      readonly runtimeMode?: RuntimeMode | undefined;
    }) => Effect.Effect<OpenBotBot, OpenBotBotError>;
    readonly update: (input: {
      readonly botId: string;
      readonly name?: string | undefined;
      readonly title?: string | undefined;
    }) => Effect.Effect<OpenBotBot, OpenBotBotError>;
    /** Forgets the bot. Its project, threads and files stay, as an ordinary project. */
    readonly remove: (botId: string) => Effect.Effect<void, OpenBotBotError>;
    readonly readInstructions: (
      botId: string,
    ) => Effect.Effect<
      { fileName: "AGENTS.md" | "CLAUDE.md"; exists: boolean; text: string },
      OpenBotBotError
    >;
    readonly saveInstructions: (input: {
      readonly botId: string;
      readonly text: string;
      readonly expected: string;
    }) => Effect.Effect<
      { fileName: "AGENTS.md" | "CLAUDE.md"; exists: boolean; text: string },
      OpenBotBotError
    >;
  }
>()("t3/openbot/OpenBotBots") {}

const slug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "") || "bot";

const instructionsFailure = (error: AgentInstructionsFileRefused | AgentInstructionsFileFailed) =>
  error._tag === "AgentInstructionsFileRefused"
    ? failure(
        error.reason,
        error.reason == "changed"
          ? "The rules file changed since it was opened. Reload it and try again."
          : error.reason == "too-large"
            ? "The rules file is too large to edit here."
            : "The rules file points outside the bot's workspace.",
      )
    : failure(
        "failed",
        error.operation == "read"
          ? "Could not read the rules file."
          : "Could not save the rules file.",
      );

const make = Effect.gen(function* () {
  const channels = yield* OpenBotChannels;
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettingsService;
  const environment = yield* ServerEnvironment;
  const projects = yield* BotProjects;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { bots } = channels;

  const workspaceOf = (bot: Bot) => bot.workspacePath || path.join(config.stateDir, "bots", bot.id);
  const view = (bot: BotProfile): OpenBotBot => ({
    id: bot.id,
    name: bot.name,
    title: bot.title,
    projectId: ProjectId.make(bot.projectId),
    workspacePath: workspaceOf(bot),
    modelSelection: bot.modelSelection,
    runtimeMode: bot.runtimeMode,
  });
  const list = () => bots.profiles().map(view);
  const changed = PubSub.publish(channels.events, { type: "bots" }).pipe(Effect.asVoid);
  const known = (botId: string) => {
    const bot = bots.get(botId);
    return bot === undefined
      ? Effect.fail(failure("not-found", `No bot ${botId}.`))
      : Effect.succeed(bot);
  };
  const viewOf = (botId: string) => {
    const profile = bots.profile(botId);
    return profile === undefined
      ? Effect.fail(failure("not-found", `No bot ${botId}.`))
      : Effect.succeed(view(profile));
  };

  const freeId = Effect.fn("OpenBotBots.freeId")(function* (name: string) {
    const base = `bot-${slug(name)}`;
    for (let suffix = 1; ; suffix += 1) {
      const id = suffix == 1 ? base : `${base}-${suffix}`;
      const taken =
        bots.get(id) !== undefined ||
        (yield* fs
          .exists(path.join(config.stateDir, "bots", id))
          .pipe(Effect.mapError(failed("Could not check the bot's workspace"))));
      if (!taken) return id;
    }
  });

  /** Puts the project in the Bots space and sets what the bot runs on, in one settings write. */
  const placeProject = Effect.fn("OpenBotBots.placeProject")(function* (
    projectId: ProjectId,
    defaults: {
      readonly modelSelection?: ModelSelection | undefined;
      readonly runtimeMode?: RuntimeMode | undefined;
    },
  ) {
    const settings = yield* settingsService.getSettings;
    const environmentId = yield* environment.getEnvironmentId;
    const now = DateTime.formatIso(yield* DateTime.now);
    const { spaces, assignments } = settings.projectSpaces;
    const spaceLive = spaces.some((space) => space.id == BOTS_SPACE_ID && space.deletedAt === null);
    const order = Math.max(-1, ...spaces.map((space) => space.order)) + 1;
    const hasDefaults = defaults.modelSelection !== undefined || defaults.runtimeMode !== undefined;
    yield* settingsService.updateSettings({
      ...(hasDefaults
        ? {
            // A patch replaces the project's whole override set, so keep what is there.
            projectSettingsOverrides: {
              [projectId]: {
                ...settings.projectSettingsOverrides[projectId],
                ...(defaults.modelSelection === undefined
                  ? {}
                  : { defaultModelSelection: defaults.modelSelection }),
                ...(defaults.runtimeMode === undefined
                  ? {}
                  : { defaultRuntimeMode: defaults.runtimeMode }),
              },
            },
          }
        : {}),
      projectSpaces: {
        spaces: spaceLive
          ? spaces
          : [
              ...spaces.filter((space) => space.id != BOTS_SPACE_ID),
              { id: BOTS_SPACE_ID, name: BOTS_SPACE_NAME, order, updatedAt: now, deletedAt: null },
            ],
        assignments: {
          ...assignments,
          [`${environmentId}:${projectId}`]: { spaceId: BOTS_SPACE_ID, updatedAt: now },
        },
      },
    });
  });

  return OpenBotBots.of({
    list,
    changes: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(channels.events);
        return Stream.concat(
          Stream.sync(list),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => event.type == "bots"),
            Stream.map(list),
          ),
        );
      }),
    ),
    create: Effect.fn("OpenBotBots.create")(function* (input) {
      const name = input.name.trim();
      const title = input.title?.trim() ?? "";
      const id = yield* freeId(name);
      const workspacePath = path.join(config.stateDir, "bots", id);
      yield* seedBotWorkspace(workspacePath, { name, title }).pipe(
        Effect.mapError(failed("Could not prepare the bot's workspace")),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      const projectId = yield* projects.create({ workspaceRoot: workspacePath, title: name });
      yield* placeProject(projectId, input).pipe(
        Effect.mapError(failed("Could not save the bot's settings")),
      );
      yield* channels.refreshSettings.pipe(
        Effect.mapError(failed("Could not read the bot's settings")),
      );
      bots.upsert({ id, name, title, avatar: null, projectId, workspacePath });
      yield* changed;
      return yield* viewOf(id);
    }),
    update: Effect.fn("OpenBotBots.update")(function* (input) {
      const bot = yield* known(input.botId);
      const name = input.name?.trim() ?? bot.name;
      const title = input.title?.trim() ?? bot.title;
      if (name != bot.name) yield* projects.rename(ProjectId.make(bot.projectId), name);
      bots.upsert({ ...bot, name, title });
      yield* changed;
      return yield* viewOf(bot.id);
    }),
    remove: Effect.fn("OpenBotBots.remove")(function* (botId) {
      yield* known(botId);
      bots.remove(botId);
      yield* changed;
    }),
    readInstructions: Effect.fn("OpenBotBots.readInstructions")(function* (botId) {
      const bot = yield* known(botId);
      return yield* readAgentInstructionsFile(workspaceOf(bot)).pipe(
        Effect.mapError(instructionsFailure),
      );
    }),
    saveInstructions: Effect.fn("OpenBotBots.saveInstructions")(function* (input) {
      const bot = yield* known(input.botId);
      return yield* saveAgentInstructionsFile(workspaceOf(bot), input.text, input.expected).pipe(
        Effect.mapError(instructionsFailure),
      );
    }),
  });
});

export const layer = Layer.effect(OpenBotBots, make);
