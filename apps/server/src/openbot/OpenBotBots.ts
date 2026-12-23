// What the person does with bots: each is a T3 project, hidden from the Code tab, whose root holds its
// AGENTS.md, running on that project's model and permissions. Its DMs are the project's threads.
import {
  type ApplicationStoredEvent,
  CommandId,
  type ModelSelection,
  OPENBOT_AVATAR_HUES,
  type OpenBotAvatarHue,
  type OpenBotAvatarImage,
  type OpenBotBackupModels,
  type OpenBotRunSettings,
  type OpenBotBot,
  type OpenBotMarketplaceInput,
  type OpenBotMarketplaceResult,
  OpenBotBotError,
  OpenBotChannelError,
  type OpenBotBotList,
  type OpenBotNotificationLevel,
  type OpenBotBotMemories,
  type OpenBotBotMemoryInput,
  type OpenBotBotErrorReason,
  ProjectId,
  ProjectSpaceId,
  type ProjectTrackedFolder,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  folderInside,
  type AgentInstructionsFileFailed,
  type AgentInstructionsFileRefused,
  AgentNotificationLevelStore,
  OWNER_NOTIFICATION_KEY,
  DATA_SKILL_SLUG,
  ManagedSkillService,
  SKILL_CREATOR_SKILL_SLUG,
  dataSkillMarkdown,
  openBotIdentity,
  siteHostingSkillMarkdown,
  skillCreatorMarkdown,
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
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import type { makeBotImport } from "./BotImport.ts";
import { makeBotTransfer } from "./BotTransfer.ts";
import { makeBotInstallers } from "./BotMarketplace.ts";
import * as ServerConfig from "../config.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { isValidLocalHindsightUrl } from "./ExternalMemory.ts";
import { BOT_ESSENTIAL_MEMORY_BUDGET_BYTES } from "./BotMemories.ts";
import type { Bot, BotProfile } from "./BotRegistry.ts";
import { copyBotWorkspace, seedBotWorkspace, reviewedBotRules } from "./BotWorkspace.ts";
import { removePictures, resolvePicture, writePicture } from "./ChannelPictures.ts";
import {
  ChannelViewer,
  LOCAL_ACCESS_SERVER_ID,
  agentAccessRank,
  type AgentAccessLevel,
} from "./AgentAccessStore.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";

const BOTS_SPACE_ID = ProjectSpaceId.make("openbot-bots");

const failure = (reason: OpenBotBotErrorReason, message: string) =>
  new OpenBotBotError({ reason, message });
const failed = (message: string) => (cause: unknown) =>
  failure("failed", `${message}: ${cause instanceof Error ? cause.message : String(cause)}`);

/** A project change made outside the bot, which the bot follows. */
export type ProjectChange =
  | { readonly type: "renamed"; readonly projectId: ProjectId; readonly title: string }
  | { readonly type: "deleted"; readonly projectId: ProjectId };

/** T3 projects, as far as bots use them. */
export class BotProjects extends Context.Service<
  BotProjects,
  {
    readonly create: (input: {
      readonly workspaceRoot: string;
      readonly title: string;
    }) => Effect.Effect<ProjectId, OpenBotBotError>;
    readonly rename: (projectId: ProjectId, title: string) => Effect.Effect<void, OpenBotBotError>;
    readonly setTrackedFolders: (
      projectId: ProjectId,
      folders: ReadonlyArray<ProjectTrackedFolder>,
    ) => Effect.Effect<void, OpenBotBotError>;
    /** Undoes a create whose later steps failed. */
    readonly remove: (projectId: ProjectId) => Effect.Effect<void, OpenBotBotError>;
    /** Renames and deletes from now on. */
    readonly changes: Stream.Stream<ProjectChange>;
  }
>()("t3/openbot/OpenBotBots/BotProjects") {}

const projectChangeOf = (stored: ApplicationStoredEvent): ProjectChange | null => {
  if (!("aggregateKind" in stored) || stored.aggregateKind != "project") return null;
  if (stored.type == "project.deleted") {
    return { type: "deleted", projectId: stored.payload.projectId };
  }
  if (stored.type == "project.meta-updated" && stored.payload.title !== undefined) {
    return { type: "renamed", projectId: stored.payload.projectId, title: stored.payload.title };
  }
  return null;
};

export const botProjectsLayer = Layer.effect(
  BotProjects,
  Effect.gen(function* () {
    const projects = yield* ProjectService;
    const events = yield* OrchestrationEventStore;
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
      setTrackedFolders: Effect.fn("BotProjects.setTrackedFolders")(function* (projectId, folders) {
        yield* projects
          .update({ commandId: yield* commandId, projectId, trackedFolders: folders })
          .pipe(Effect.mapError(failed("Could not update the bot project's tracked folders")));
      }),
      remove: Effect.fn("BotProjects.remove")(function* (projectId) {
        yield* projects
          .delete({ commandId: yield* commandId, projectId, force: true })
          .pipe(Effect.mapError(failed("Could not delete the bot's project")));
      }),
      // Read the cursor first so a change made while subscribing is replayed, not missed.
      changes: Stream.unwrap(
        events.latestApplicationSequence.pipe(
          Effect.map((afterSequence) => events.streamApplicationEvents({ afterSequence })),
        ),
      ).pipe(
        Stream.map(projectChangeOf),
        Stream.filter((change): change is ProjectChange => change !== null),
        Stream.tapCause((cause) => Effect.logWarning("bot project changes failed", { cause })),
        // The schedule never ends, so no failure gets past it.
        Stream.retry(Schedule.spaced("5 seconds")),
        Stream.orDie,
      ),
    });
  }),
).pipe(Layer.provide(SecureRandom.layerWebCrypto));

export class OpenBotBots extends Context.Service<
  OpenBotBots,
  {
    readonly importArchive: Effect.Success<ReturnType<typeof makeBotImport>>;
    readonly transfer: Effect.Success<ReturnType<typeof makeBotTransfer>>;
    readonly marketplace: (
      input: OpenBotMarketplaceInput,
    ) => Effect.Effect<OpenBotMarketplaceResult, OpenBotBotError>;
    readonly skills: OpenBotChannels["Service"]["skills"];
    readonly generateProfile: OpenBotChannels["Service"]["generateProfile"];
    readonly list: () => OpenBotBotList;
    /** The list now, then again whenever a bot or the settings it runs on change. */
    readonly changes: Stream.Stream<OpenBotBotList, OpenBotBotError>;
    /** T3 Connect sends activity for the linked account, independently of the requesting session. */
    readonly ownerMutes: Stream.Stream<ProjectId>;
    readonly ownerNotificationLevel: (
      projectId: ProjectId,
    ) => Effect.Effect<OpenBotNotificationLevel, OpenBotBotError>;
    readonly setMuted: (botId: string, muted: boolean) => Effect.Effect<void, OpenBotBotError>;
    readonly setNotificationLevel: (
      botId: string,
      level: OpenBotNotificationLevel | null,
    ) => Effect.Effect<void, OpenBotBotError>;
    readonly create: (
      input: OpenBotRunSettings & {
        readonly name: string;
        readonly title?: string | undefined;
        readonly modelSelection?: ModelSelection | undefined;
        readonly runtimeMode?: RuntimeMode | undefined;
        readonly duties?: string | undefined;
        readonly avatarSeed?: string | undefined;
        readonly avatarHue?: OpenBotAvatarHue | null | undefined;
        readonly sectionId?: string | null | undefined;
        readonly copyFromBotId?: string | undefined;
      },
    ) => Effect.Effect<OpenBotBot, OpenBotBotError>;
    readonly update: (
      input: OpenBotRunSettings & {
        readonly botId: string;
        readonly name?: string | undefined;
        readonly title?: string | undefined;
        readonly duties?: string | undefined;
        readonly modelSelection?: ModelSelection | undefined;
        readonly runtimeMode?: RuntimeMode | undefined;
        readonly backupModels?: OpenBotBackupModels | null | undefined;
        readonly avatarHue?: OpenBotAvatarHue | null | undefined;
        readonly avatarSeed?: string | undefined;
        readonly sectionId?: string | null | undefined;
        readonly reviewedRules?: { readonly expected: string; readonly text: string } | undefined;
        readonly avatarImage?: OpenBotAvatarImage | null | undefined;
      },
    ) => Effect.Effect<OpenBotBot, OpenBotBotError>;
    readonly setHidden: (
      botId: string,
      hidden: boolean,
    ) => Effect.Effect<OpenBotBot, OpenBotBotError>;
    /** Sets the bot aside until restored. Its project, threads and files stay. */
    readonly remove: (botId: string) => Effect.Effect<void, OpenBotBotError>;
    readonly restore: (botId: string) => Effect.Effect<OpenBotBot, OpenBotBotError>;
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
    readonly memories: (botId: string) => Stream.Stream<OpenBotBotMemories, OpenBotBotError>;
    readonly memory: (input: OpenBotBotMemoryInput) => Effect.Effect<void, OpenBotBotError>;
  }
>()("t3/openbot/OpenBotBots") {}

const slug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/gu, "") || "bot";

function updateBotDutiesMarkdown(input: {
  readonly existingText: string | null;
  readonly previous: { readonly name: string; readonly title: string };
  readonly name: string;
  readonly title: string;
  readonly duties: string;
}): string {
  const body = input.duties.trim();
  const section = body.length > 0 ? `## Duties\n\n${body}\n` : "## Duties\n\n";
  if (input.existingText === null || input.existingText.trim().length === 0) {
    return `# ${input.name}\n\n${openBotIdentity(input.name, input.title)}\n\n${section}`;
  }
  const normalized = reviewedBotRules(input.existingText, input.previous, input.name, input.title);
  const headingMatch = /^##[ \t]+Duties[ \t]*$/mu.exec(normalized);
  if (headingMatch === null) {
    const trimmed = normalized.replace(/\s+$/u, "");
    return `${trimmed}\n\n${section}`;
  }
  const start = headingMatch.index;
  const afterHeading = start + headingMatch[0].length;
  const rest = normalized.slice(afterHeading);
  const nextHeading = /\n#{1,2}[ \t]+\S/u.exec(rest);
  const before = normalized.slice(0, start);
  if (nextHeading === null) {
    return `${before}${section}`;
  }
  const trailing = rest.slice(nextHeading.index + 1);
  return `${before}${section}\n${trailing}`;
}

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
  const projects = yield* BotProjects;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { bots } = channels;
  // The packaged server embeds OpenBot's 3 managed skills. OpenBot's synchronizer takes file paths.
  const managedSkills = yield* Effect.gen(function* () {
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-skills-" });
    const specs: ReadonlyArray<{ readonly slug: string; readonly markdown: string }> = [
      { slug: SKILL_CREATOR_SKILL_SLUG, markdown: skillCreatorMarkdown },
      { slug: DATA_SKILL_SLUG, markdown: dataSkillMarkdown },
      { slug: "openbot-site-hosting", markdown: siteHostingSkillMarkdown },
    ];
    const services: ManagedSkillService[] = [];
    const activeAgents = bots.list().filter((agent) => agent.workspacePath.length > 0);
    for (const spec of specs) {
      const skillDir = path.join(dir, spec.slug);
      yield* fs.makeDirectory(skillDir, { recursive: true });
      const source = path.join(skillDir, "SKILL.md");
      yield* fs.writeFileString(source, spec.markdown);
      const managed = new ManagedSkillService(source, undefined, undefined, spec.slug);
      yield* managed.syncAll(activeAgents);
      services.push(managed);
    }
    return services;
  }).pipe(
    Effect.catch(() =>
      Effect.as(
        Effect.logWarning("Could not prepare OpenBot's managed skills."),
        [] as ManagedSkillService[],
      ),
    ),
  );
  const syncCreator = (id: string) => {
    const agent = bots.list().find((agent) => agent.id == id);
    if (!agent?.workspacePath || managedSkills.length === 0) return Effect.void;
    return Effect.forEach(managedSkills, (managed) => managed.syncAgent(agent), { discard: true });
  };

  const workspaceOf = (bot: Bot) => bot.workspacePath || path.join(config.stateDir, "bots", bot.id);
  const resolvePolicyAvatarHue = (botId: string, current: OpenBotAvatarHue | null) => {
    const accent = channels.adminPolicies.agentOverrides(botId).accentColor?.trim();
    if (!accent) return current;
    const numeric = Number(accent);
    if (Number.isInteger(numeric) && (OPENBOT_AVATAR_HUES as readonly number[]).includes(numeric)) {
      return numeric as OpenBotAvatarHue;
    }
    return current;
  };
  const view = (bot: BotProfile): OpenBotBot => ({
    ...(bot.hiddenAt === undefined ? {} : { hiddenAt: bot.hiddenAt }),
    id: bot.id,
    name: bot.name,
    title: bot.title,
    projectId: ProjectId.make(bot.projectId),
    workspacePath: workspaceOf(bot),
    access: bot.access ?? "full",
    modelSelection: bot.modelSelection,
    runtimeMode: bot.runtimeMode,
    backupModels: bot.backupModels ?? null,
    taskLimit: bot.taskLimit ?? null,
    busyMessageMode: bot.busyMessageMode ?? null,
    avatarUrl: bot.avatarUrl,
    avatarHue: resolvePolicyAvatarHue(bot.id, bot.avatarHue),
    ...(bot.avatarSeed ? { avatarSeed: bot.avatarSeed } : {}),
    ...(bot.avatarColor !== undefined ? { avatarColor: bot.avatarColor } : {}),
    ...(bot.chatColor !== undefined ? { chatColor: bot.chatColor } : {}),
    ...(bot.liveVoice !== undefined ? { liveVoice: bot.liveVoice } : {}),
    ...(bot.spokenVoice !== undefined ? { spokenVoice: bot.spokenVoice } : {}),
    ...(bot.sessionSettingOverrides !== undefined
      ? { sessionSettingOverrides: bot.sessionSettingOverrides }
      : {}),
    ...(bot.fastMode !== undefined ? { fastMode: bot.fastMode } : {}),
    ...(bot.quickAcknowledgement !== undefined
      ? { quickAcknowledgement: bot.quickAcknowledgement }
      : {}),
  });
  const pictureKey = (botId: string) => `bot-${botId}`;
  const savePicture = (
    botId: string,
    image: { readonly mimeType: OpenBotAvatarImage["mimeType"]; readonly bytes: Uint8Array },
  ) =>
    writePicture(config.attachmentsDir)(pictureKey(botId), image).pipe(
      Effect.mapError(failed("Could not save the bot's picture")),
    );
  /** OpenBot copies the source's picture file, so the copy keeps it after the source changes. */
  const copyPicture = Effect.fn("OpenBotBots.copyPicture")(function* (
    url: string | null,
    botId: string,
  ) {
    const picture = resolvePicture(config.attachmentsDir, url);
    if (picture === null) return null;
    const bytes = yield* fs
      .readFile(picture.path)
      .pipe(Effect.mapError(failed("Could not read the bot's picture")));
    const mimeType = picture.mimeType as OpenBotAvatarImage["mimeType"];
    return (yield* savePicture(botId, { mimeType, bytes })).url;
  });
  const list = (): OpenBotBotList => ({
    bots: bots.profiles().map(view),
    removed: bots.removed().map((bot) => ({
      id: bot.id,
      name: bot.name,
      title: bot.title,
      projectId: ProjectId.make(bot.projectId),
    })),
  });
  const ownerMutes = yield* PubSub.unbounded<ProjectId>();
  const notifications = new AgentNotificationLevelStore(
    path.join(config.stateDir, "openbot-notification-levels.json"),
  );
  const notificationKey = Effect.map(ChannelViewer, (viewer) =>
    viewer.admin ? OWNER_NOTIFICATION_KEY : viewer.id,
  );
  const loadNotifications = yield* Effect.cached(
    notifications.load().pipe(Effect.mapError(failed("Could not load notification preferences"))),
  );
  const changed = PubSub.publish(channels.events, { type: "bots" }).pipe(Effect.asVoid);
  const guardSafeMode = (kind: "chat" | "manage" = "manage") =>
    channels.safeMode
      .guardOperation(kind)
      .pipe(Effect.mapError((error) => failure("failed", error.message)));
  const requireBotAccess = (botId: string, required: Exclude<AgentAccessLevel, "none">) =>
    ChannelViewer.pipe(
      Effect.flatMap((viewer) => {
        if (viewer.admin) return Effect.void;
        const level = channels.agentAccess.levelForPerson(
          viewer.id,
          botId,
          "manage",
          LOCAL_ACCESS_SERVER_ID,
          "member",
        );
        return agentAccessRank(level) >= agentAccessRank(required)
          ? Effect.void
          : Effect.fail(
              failure(
                "failed",
                required === "manage"
                  ? "You do not have manage access to this agent."
                  : required === "chat"
                    ? "You do not have chat access to this agent."
                    : "You do not have access to this agent.",
              ),
            );
      }),
    );
  const requireAdminViewer = (action: string) =>
    ChannelViewer.pipe(
      Effect.filterOrFail(
        (viewer) => viewer.admin,
        () => failure("failed", `Only administrators can ${action}.`),
      ),
    );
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
        bots.has(id) ||
        (yield* fs
          .exists(path.join(config.stateDir, "bots", id))
          .pipe(Effect.mapError(failed("Could not check the bot's workspace"))));
      if (!taken) return id;
    }
  });

  // Earlier builds kept bot projects in a "Bots" space; bots now have the sidebar's Channels tab.
  const retireBotsSpace = Effect.gen(function* () {
    const { spaces } = (yield* settingsService.getSettings).projectSpaces;
    const space = spaces.find((candidate) => candidate.id == BOTS_SPACE_ID);
    if (space === undefined || space.deletedAt !== null) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    // Spaces merge by newest write, so only the space itself is updated.
    yield* settingsService.updateSettings({
      projectSpaces: { spaces: [{ ...space, updatedAt: now, deletedAt: now }], assignments: {} },
    });
  });
  yield* retireBotsSpace.pipe(
    Effect.catchCause((cause) => Effect.logWarning("could not retire the Bots space", { cause })),
  );

  const ownerOf = (projectId: ProjectId) =>
    [...bots.all(), ...bots.removed()].find((bot) => bot.projectId == projectId);
  const syncMemberFolders = Effect.fn("OpenBotBots.syncMemberFolders")(function* (agentId: string) {
    // ChannelStore invokes memberFoldersChanged before updating projection_channels; yield so the
    // transaction commits before reading the new union of folders.
    yield* Effect.yieldNow;
    const bot = bots.get(agentId);
    if (bot === undefined) return;
    const tracked = yield* channels.folders.forProject(bot.projectId);
    if (tracked === undefined) return;
    yield* projects.setTrackedFolders(ProjectId.make(bot.projectId), tracked).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not sync channel folders to bot project", {
          botId: agentId,
          cause,
        }),
      ),
    );
  });
  const channelEvents = yield* PubSub.subscribe(channels.events);
  yield* Stream.fromSubscription(channelEvents).pipe(
    Stream.runForEach((event) =>
      event.type == "memberFolders"
        ? Effect.forEach(event.agentIds, syncMemberFolders, { discard: true })
        : Effect.void,
    ),
    Effect.forkScoped,
  );
  yield* Effect.forkScoped(
    Stream.runForEach(projects.changes, (change) => {
      const bot = ownerOf(change.projectId);
      if (bot === undefined) return Effect.void;
      if (change.type == "deleted") {
        bots.forget(bot.id);
        return Effect.forEach(
          channels.agentRoutines.listRecords(bot.id),
          (routine) => channels.agentRoutines.deleteRoutine(bot.id, routine.id),
          { discard: true },
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              for (const deliveryId of channels.mailbox.queuedDeliveryIds(bot.id)) {
                channels.mailbox.cancelNow(bot.id, deliveryId);
              }
              channels.botMemories.actions.clear(bot.id);
              channels.agentTasks.deleteForAgent(bot.id);
              channels.service.removeDeletedMembers(
                new Set([...bots.all(), ...bots.removed()].map((candidate) => candidate.id)),
              );
            }),
          ),
          Effect.andThen(
            loadNotifications.pipe(
              Effect.andThen(
                notifications.set(OWNER_NOTIFICATION_KEY, { agentId: bot.id, level: null }),
              ),
              Effect.ignore,
            ),
          ),
          Effect.andThen(channels.service.settleAgentDeliveries(bot.id).pipe(Effect.ignore)),
          Effect.andThen(channels.webhooks.forget(bot.id)),
          Effect.andThen(channels.sidebar.removeAgent(bot.id)),
          Effect.catch((error) =>
            Effect.logWarning("Could not forget the deleted bot’s folder.", error),
          ),
          Effect.andThen(channels.dashboard.service.removeAgent(bot.id).pipe(Effect.ignore)),
          Effect.andThen(channels.dashboardPages.removeAgent(bot.id).pipe(Effect.ignore)),
          Effect.andThen(channels.widgets.removeAgent(bot.id).pipe(Effect.ignore)),
          Effect.andThen(channels.library.removeAgent(bot.id).pipe(Effect.ignore)),
          Effect.andThen(removePictures(config.attachmentsDir, pictureKey(bot.id))),
          Effect.andThen(changed),
        );
      }
      if (change.title == bot.name) return Effect.void;
      bots.rename(bot.id, change.title);
      return changed;
    }),
  );

  const withFolder = (
    sectionId: string | null | undefined,
    id: string,
    save: Effect.Effect<OpenBotBot, OpenBotBotError>,
  ) =>
    sectionId === undefined
      ? save
      : channels.sidebar
          .withProfileAssignment(sectionId, (assign) => Effect.andThen(assign(id), save))
          .pipe(
            Effect.mapError((error) =>
              error._tag == "OpenBotBotError"
                ? error
                : failed("Could not save the bot's folder")(error.cause),
            ),
          );

  const actions: Omit<OpenBotBots["Service"], "marketplace" | "importArchive" | "transfer"> = {
    skills: channels.skills,
    generateProfile: channels.generateProfile,
    list,
    changes: Stream.unwrap(
      Effect.gen(function* () {
        yield* loadNotifications;
        const viewer = yield* ChannelViewer;
        const key = yield* notificationKey;
        const subscription = yield* PubSub.subscribe(channels.events);
        const snapshot = () => {
          const levels = notifications.levels(key);
          const current = list();
          const visibleBots = viewer.admin
            ? current.bots
            : current.bots.filter(
                (bot) =>
                  channels.agentAccess.levelForPerson(
                    viewer.id,
                    bot.id,
                    "manage",
                    LOCAL_ACCESS_SERVER_ID,
                    "member",
                  ) !== "none",
              );
          return {
            ...current,
            bots: visibleBots.map((bot) => ({
              ...bot,
              notificationLevel: levels.get(bot.id) ?? null,
            })),
          };
        };
        return Stream.concat(
          Stream.sync(snapshot),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(
              (event) =>
                event.type == "bots" ||
                event.type == "access" ||
                (event.type == "botNotifications" && event.key == key),
            ),
            Stream.map(snapshot),
          ),
        );
      }),
    ),
    create: Effect.fn("OpenBotBots.create")(function* (input) {
      yield* guardSafeMode("manage");
      yield* requireAdminViewer("create bots");
      const viewer = yield* ChannelViewer;
      const maxAgents = channels.adminPolicies.effectiveMaxAgents();
      if (bots.all().length >= maxAgents) {
        return yield* failure(
          "failed",
          `Agent limit reached (max ${maxAgents} agents allowed by host policy).`,
        );
      }
      const name = input.name.trim();
      const source =
        input.copyFromBotId === undefined ? undefined : yield* viewOf(input.copyFromBotId);
      const rules = source
        ? yield* readAgentInstructionsFile(source.workspacePath).pipe(
            Effect.mapError(instructionsFailure),
          )
        : undefined;
      const title = source ? source.title : (input.title?.trim() ?? "");
      const id = yield* freeId(name);
      return yield* withFolder(
        input.sectionId,
        id,
        Effect.gen(function* () {
          const workspacePath = path.join(config.stateDir, "bots", id);
          // A failed create takes back what it made, so a retry starts clean.
          const undo = <E>(what: string, cleanup: Effect.Effect<void, E>) =>
            cleanup.pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(`could not undo the bot's ${what}`, { botId: id, cause }),
              ),
            );
          const removeWorkspace = undo("workspace", fs.remove(workspacePath, { recursive: true }));
          const removePicture = removePictures(config.attachmentsDir, pictureKey(id));
          const projectId = yield* Effect.gen(function* () {
            if (
              source &&
              (yield* fs.exists(source.workspacePath).pipe(Effect.orElseSucceed(() => false)))
            ) {
              yield* copyBotWorkspace(source.workspacePath, workspacePath).pipe(
                Effect.mapError(failed("Could not copy the bot's workspace")),
              );
            }
            yield* seedBotWorkspace(
              workspacePath,
              { name, title },
              input.duties,
              rules?.exists ? rules.text : undefined,
            ).pipe(
              Effect.mapError(failed("Could not prepare the bot's workspace")),
              Effect.provideService(FileSystem.FileSystem, fs),
              Effect.provideService(Path.Path, path),
            );
            return yield* projects.create({ workspaceRoot: workspacePath, title: name });
          }).pipe(Effect.onError(() => removeWorkspace));
          const avatarUrl = source
            ? yield* copyPicture(source.avatarUrl, id).pipe(
                Effect.onError(() =>
                  Effect.andThen(undo("project", projects.remove(projectId)), removeWorkspace).pipe(
                    Effect.andThen(removePicture),
                  ),
                ),
              )
            : null;
          const additionalFolders = yield* Effect.gen(function* () {
            yield* channels
              .placeProject(
                projectId,
                source
                  ? {
                      modelSelection: source.modelSelection ?? undefined,
                      runtimeMode: source.runtimeMode,
                    }
                  : input,
              )
              .pipe(Effect.mapError(failed("Could not save the bot's settings")));
            const original = source ? yield* known(source.id) : undefined;
            const additionalFolders = original?.additionalFolders;
            const excludedFolders = original?.excludedFolders?.map((folder) =>
              folderInside(original.workspacePath, folder)
                ? path.join(workspacePath, path.relative(original.workspacePath, folder))
                : folder,
            );
            const profile = {
              id,
              name,
              title,
              avatarUrl,
              additionalFolders,
              excludedFolders,
              access: (source ?? input).access,
              avatarHue: source ? source.avatarHue : (input.avatarHue ?? null),
              avatarSeed: (source ?? input).avatarSeed,
              avatarColor: (source ?? input).avatarColor,
              chatColor: (source ?? input).chatColor,
              liveVoice: (source ?? input).liveVoice,
              spokenVoice: (source ?? input).spokenVoice,
              sessionSettingOverrides: (source ?? input).sessionSettingOverrides,
              fastMode: (source ?? input).fastMode,
              quickAcknowledgement: (source ?? input).quickAcknowledgement,
              projectId,
              workspacePath,
              ...(source ? { backupModels: source.backupModels } : {}),
              taskLimit: (source ?? input).taskLimit,
              busyMessageMode: (source ?? input).busyMessageMode,
            };
            yield* Effect.try({
              try: () => {
                if (!original) return bots.upsert(profile);
                // New routine IDs must be committed with the listing, or an upgrade could edit the source bot.
                channels.database.dispatch("bot-copy:" + projectId, [], () => {
                  channels.botMemories.duplicate(original.id, id);
                  const copies = channels.agentRoutines.duplicate(original.id, id);
                  const listing = original.marketplaceSource;
                  bots.upsert({
                    ...profile,
                    ...(listing
                      ? {
                          marketplaceSource: {
                            ...listing,
                            routineIds: listing.routineIds.flatMap((key) => {
                              const copy = copies.get(key);
                              return copy ? [copy.id] : [];
                            }),
                          },
                        }
                      : {}),
                  });
                  return null;
                });
              },
              catch: failed("Could not save the new bot"),
            });
            return additionalFolders;
          }).pipe(
            Effect.onError(() =>
              Effect.andThen(undo("project", projects.remove(projectId)), removeWorkspace).pipe(
                Effect.andThen(removePicture),
              ),
            ),
          );
          if (additionalFolders?.length) yield* syncMemberFolders(id);
          if (source) {
            yield* channels.agentAccess.copyAgent(LOCAL_ACCESS_SERVER_ID, source.id, id).pipe(
              Effect.tap(() => PubSub.publish(channels.events, { type: "access" })),
              Effect.ignore,
            );
          }
          if (source && input.sectionId === undefined) {
            yield* channels.sidebar
              .placeDuplicateAfter(source.id, id, [...channels.sidebarChatIds()])
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Could not place the duplicated bot.", error),
                ),
              );
          }
          yield* syncCreator(id);
          yield* channels.adminPolicies
            .appendAudit({
              actor: viewer.name,
              action: "bot.create",
              target: `agent:${id}`,
              summary: `Created bot "${name}"`,
              outcome: "succeeded",
            })
            .pipe(Effect.ignore);
          yield* changed;
          return yield* viewOf(id);
        }),
      );
    }),
    update: Effect.fn("OpenBotBots.update")(function* (input) {
      yield* guardSafeMode("manage");
      yield* requireBotAccess(input.botId, "manage");
      const bot = yield* known(input.botId);
      return yield* withFolder(
        input.sectionId,
        bot.id,
        Effect.gen(function* () {
          const name = input.name?.trim() ?? bot.name;
          const title = input.title?.trim() ?? bot.title;
          if (input.reviewedRules) {
            const { text, expected } = input.reviewedRules;
            yield* saveAgentInstructionsFile(
              workspaceOf(bot),
              reviewedBotRules(text, bot, name, title),
              expected,
            ).pipe(Effect.mapError(instructionsFailure));
          } else if (input.duties !== undefined) {
            const currentRules = yield* readAgentInstructionsFile(workspaceOf(bot)).pipe(
              Effect.mapError(instructionsFailure),
            );
            const nextText = updateBotDutiesMarkdown({
              existingText: currentRules.exists ? currentRules.text : null,
              previous: bot,
              name,
              title,
              duties: input.duties,
            });
            yield* saveAgentInstructionsFile(
              workspaceOf(bot),
              nextText,
              currentRules.exists ? currentRules.text : "",
            ).pipe(Effect.mapError(instructionsFailure));
          }
          if (name != bot.name) yield* projects.rename(ProjectId.make(bot.projectId), name);
          if (input.modelSelection !== undefined || input.runtimeMode !== undefined) {
            yield* channels
              .placeProject(ProjectId.make(bot.projectId), input)
              .pipe(Effect.mapError(failed("Could not save the bot's settings")));
          }
          const previous =
            input.avatarImage === undefined
              ? null
              : resolvePicture(config.attachmentsDir, bot.avatarUrl);
          const avatarUrl =
            input.avatarImage === undefined
              ? bot.avatarUrl
              : input.avatarImage === null
                ? null
                : (yield* savePicture(bot.id, {
                    mimeType: input.avatarImage.mimeType,
                    bytes: Buffer.from(input.avatarImage.base64, "base64"),
                  })).url;
          // Project and file writes can overlap edits from another device. Apply only the submitted fields.
          const current = yield* known(input.botId);
          bots.upsert({
            ...current,
            ...(input.name === undefined ? {} : { name }),
            ...(input.title === undefined ? {} : { title }),
            ...(input.avatarImage === undefined ? {} : { avatarUrl }),
            ...(input.avatarSeed === undefined ? {} : { avatarSeed: input.avatarSeed }),
            ...(input.avatarHue === undefined ? {} : { avatarHue: input.avatarHue }),
            ...(input.avatarColor === undefined ? {} : { avatarColor: input.avatarColor }),
            ...(input.chatColor === undefined ? {} : { chatColor: input.chatColor }),
            ...(input.liveVoice === undefined ? {} : { liveVoice: input.liveVoice }),
            ...(input.spokenVoice === undefined ? {} : { spokenVoice: input.spokenVoice }),
            ...(input.sessionSettingOverrides === undefined
              ? {}
              : { sessionSettingOverrides: input.sessionSettingOverrides }),
            ...(input.fastMode === undefined ? {} : { fastMode: input.fastMode }),
            ...(input.quickAcknowledgement === undefined
              ? {}
              : { quickAcknowledgement: input.quickAcknowledgement }),
            ...(input.access === undefined ? {} : { access: input.access }),
            ...(input.taskLimit === undefined ? {} : { taskLimit: input.taskLimit }),
            ...(input.busyMessageMode === undefined
              ? {}
              : { busyMessageMode: input.busyMessageMode }),
            ...(input.backupModels === undefined ? {} : { backupModels: input.backupModels }),
          });
          if (input.taskLimit !== undefined && input.taskLimit != current.taskLimit) {
            yield* channels
              .wakeBot(bot.id)
              .pipe(Effect.mapError(failed("Could not resume queued work")));
          }
          if (previous !== null) {
            yield* fs.remove(previous.path, { force: true }).pipe(Effect.ignore);
          }
          yield* changed;
          return yield* viewOf(bot.id);
        }),
      );
    }),
    ownerMutes: Stream.fromPubSub(ownerMutes),
    ownerNotificationLevel: Effect.fn("OpenBotBots.ownerNotificationLevel")(function* (projectId) {
      const bot = bots.forProject(projectId);
      if (!bot) return "all" as const;
      yield* loadNotifications;
      const override = notifications.levels(OWNER_NOTIFICATION_KEY).get(bot.id);
      if (override !== undefined) return override;
      const rule = channels.adminPolicies.effectiveNotificationRule(bot.id);
      if (rule.mode === "muted") return "nothing" as const;
      if (rule.mode === "mentions") return "needs-me" as const;
      return bot.hiddenAt == null ? ("all" as const) : ("needs-me" as const);
    }),
    setNotificationLevel: Effect.fn("OpenBotBots.setNotificationLevel")(function* (botId, level) {
      yield* guardSafeMode("chat");
      yield* requireBotAccess(botId, "view");
      yield* loadNotifications;
      const bot = yield* known(botId);
      const key = yield* notificationKey;
      yield* notifications
        .set(key, { agentId: botId, level })
        .pipe(Effect.mapError(failed("Could not save notification preferences")));
      if (level === "nothing" && key == OWNER_NOTIFICATION_KEY)
        yield* PubSub.publish(ownerMutes, ProjectId.make(bot.projectId));
      yield* PubSub.publish(channels.events, { type: "botNotifications", key });
    }),
    setMuted: Effect.fn("OpenBotBots.setMuted")(function* (botId, muted) {
      yield* guardSafeMode("chat");
      yield* requireBotAccess(botId, "view");
      yield* loadNotifications;
      const bot = yield* known(botId);
      const key = yield* notificationKey;
      yield* notifications
        .set(key, { agentId: botId, level: muted ? "nothing" : null })
        .pipe(Effect.mapError(failed("Could not save notification preferences")));
      if (muted && key == OWNER_NOTIFICATION_KEY)
        yield* PubSub.publish(ownerMutes, ProjectId.make(bot.projectId));
      yield* PubSub.publish(channels.events, { type: "botNotifications", key });
    }),
    setHidden: Effect.fn("OpenBotBots.setHidden")(function* (botId, hidden) {
      yield* guardSafeMode("manage");
      yield* requireBotAccess(botId, "manage");
      const bot = yield* known(botId);
      if (bot.hiddenAt === undefined || (bot.hiddenAt != null) != hidden) {
        bots.upsert({ ...bot, hiddenAt: hidden ? DateTime.formatIso(yield* DateTime.now) : null });
        yield* changed;
      }
      return yield* viewOf(botId);
    }),
    remove: Effect.fn("OpenBotBots.remove")(function* (botId) {
      yield* guardSafeMode("manage");
      yield* requireAdminViewer("remove bots");
      const viewer = yield* ChannelViewer;
      const existing = yield* known(botId);
      yield* channels.dashboard.service
        .removeAgent(botId)
        .pipe(Effect.mapError(failed("Could not remove this bot's dashboard cards")));
      yield* channels.dashboardPages.removeAgent(botId).pipe(Effect.ignore);
      yield* channels.widgets.removeAgent(botId).pipe(Effect.ignore);
      yield* channels.library.removeAgent(botId).pipe(Effect.ignore);
      bots.remove(botId, DateTime.formatIso(yield* DateTime.now));
      yield* channels.adminPolicies
        .appendAudit({
          actor: viewer.name,
          action: "bot.remove",
          target: `agent:${botId}`,
          summary: `Removed bot "${existing.name}"`,
          outcome: "succeeded",
        })
        .pipe(Effect.ignore);
      yield* changed;
    }),
    restore: Effect.fn("OpenBotBots.restore")(function* (botId) {
      yield* guardSafeMode("manage");
      const viewer = yield* requireAdminViewer("restore bots");
      const removed = bots.getRemoved(botId);
      if (removed === undefined) {
        return yield* failure("not-found", `No removed bot ${botId}.`);
      }
      const maxAgents = channels.adminPolicies.effectiveMaxAgents();
      if (bots.all().length >= maxAgents) {
        return yield* failure(
          "failed",
          `Agent limit reached (max ${maxAgents} agents allowed by host policy).`,
        );
      }
      bots.restore(botId);
      yield* syncCreator(botId);
      yield* syncMemberFolders(botId);
      yield* channels.adminPolicies
        .appendAudit({
          actor: viewer.name,
          action: "bot.restore",
          target: `agent:${botId}`,
          summary: `Restored bot "${removed.name}"`,
          outcome: "succeeded",
        })
        .pipe(Effect.ignore);
      yield* changed;
      return yield* viewOf(botId);
    }),
    readInstructions: Effect.fn("OpenBotBots.readInstructions")(function* (botId) {
      yield* requireAdminViewer("read bot instructions");
      const bot = yield* known(botId);
      return yield* readAgentInstructionsFile(workspaceOf(bot)).pipe(
        Effect.mapError(instructionsFailure),
      );
    }),
    saveInstructions: Effect.fn("OpenBotBots.saveInstructions")(function* (input) {
      yield* guardSafeMode("manage");
      yield* requireAdminViewer("save bot instructions");
      const bot = yield* known(input.botId);
      return yield* saveAgentInstructionsFile(workspaceOf(bot), input.text, input.expected).pipe(
        Effect.mapError(instructionsFailure),
      );
    }),
    memories: (botId) => {
      const read = requireBotAccess(botId, "chat").pipe(
        Effect.andThen(known(botId)),
        Effect.andThen(
          Effect.try({
            try: (): OpenBotBotMemories => {
              const archivedMemories = channels.botMemories.listArchivedMemories(botId);
              return {
                memories: channels.botMemories.listWithSelection(botId),
                essentialBytes: channels.botMemories.essentialBytes(botId),
                essentialBudgetBytes: BOT_ESSENTIAL_MEMORY_BUDGET_BYTES,
                archivedMemories,
                archivedCount: archivedMemories.length,
                memorySettings: channels.agentMemorySettingsView(botId),
              };
            },
            catch: failed("Could not read the bot's memories"),
          }),
        ),
      );
      return Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(channels.events);
          return Stream.concat(
            Stream.fromEffect(read),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((event) => event.type == "botMemories" && event.botId == botId),
              Stream.mapEffect(() => read),
            ),
          );
        }),
      );
    },
    memory: Effect.fn("OpenBotBots.memory")(function* ({ botId, change }) {
      yield* guardSafeMode("manage");
      yield* requireBotAccess(botId, "manage");
      yield* known(botId);
      yield* Effect.try({
        try: () => {
          if (change._tag == "create") {
            channels.botMemories.createWithInclusion(botId, change.text, change.inclusion);
          } else if (change._tag == "update") {
            channels.botMemories.updateManual(botId, change.memoryId, change.text);
          } else if (change._tag == "set-inclusion") {
            channels.botMemories.setInclusion(
              botId,
              change.memoryId,
              change.inclusion,
              change.expectedRevision,
            );
          } else if (change._tag == "archive") {
            if (!channels.botMemories.archiveMemory(botId, change.memoryId)) {
              throw new Error("That memory could not be archived or is already archived.");
            }
          } else if (change._tag == "restore") {
            const outcome = channels.botMemories.restoreMemory(botId, change.memoryId);
            if (outcome === "missing") {
              throw new Error("That archived memory no longer exists.");
            }
            if (outcome === "full") {
              throw new Error("Memory limit reached; delete or archive another memory first.");
            }
          } else if (change._tag == "update-settings") {
            if (
              change.localHindsightUrl !== undefined &&
              change.localHindsightUrl !== null &&
              change.localHindsightUrl.trim().length > 0 &&
              !isValidLocalHindsightUrl(change.localHindsightUrl)
            ) {
              throw new Error(
                "Local Hindsight URL must be a valid http(s) URL without credentials.",
              );
            }
            channels.setAgentMemorySetting(botId, {
              mode: change.mode,
              ...(change.mcpServerId !== undefined ? { mcpServerId: change.mcpServerId } : {}),
              ...(change.localHindsightUrl !== undefined
                ? { localHindsightUrl: change.localHindsightUrl }
                : {}),
              ...(change.bankId !== undefined ? { bankId: change.bankId } : {}),
              ...(change.apiKey !== undefined ? { apiKey: change.apiKey } : {}),
            });
            return;
          } else if (change._tag == "delete") {
            if (!channels.botMemories.delete(botId, change.memoryId)) {
              throw new Error("That memory no longer exists.");
            }
          } else {
            channels.botMemories.actions.clear(botId);
            return;
          }
        },
        catch: failed("Could not update the bot's memories"),
      });
      if (change._tag != "clear" && change._tag != "update-settings")
        yield* PubSub.publish(channels.events, { type: "botMemories", botId });
    }),
  };
  const discard = Effect.fn("OpenBotBots.discardImport")(function* (id: string) {
    const bot = yield* known(id);
    yield* projects.remove(ProjectId.make(bot.projectId));
    channels.botMemories.actions.clear(id);
    channels.agentTasks.deleteForAgent(id);
    for (const routine of channels.agentRoutines.listRecords(id)) {
      yield* channels.agentRoutines.deleteRoutine(id, routine.id);
    }
    bots.forget(id);
    yield* loadNotifications.pipe(
      Effect.andThen(notifications.set(OWNER_NOTIFICATION_KEY, { agentId: id, level: null })),
      Effect.ignore,
    );
    for (const deliveryId of channels.mailbox.queuedDeliveryIds(id)) {
      channels.mailbox.cancelNow(id, deliveryId);
    }
    channels.service.removeDeletedMembers(
      new Set([...bots.all(), ...bots.removed()].map((candidate) => candidate.id)),
    );
    yield* channels.service.settleAgentDeliveries(id).pipe(Effect.ignore);
    yield* channels.webhooks.forget(id);
    yield* channels.dashboard.service.removeAgent(id).pipe(Effect.ignore);
    yield* channels.dashboardPages.removeAgent(id).pipe(Effect.ignore);
    yield* channels.widgets.removeAgent(id).pipe(Effect.ignore);
    yield* channels.library.removeAgent(id).pipe(Effect.ignore);
    yield* removePictures(config.attachmentsDir, pictureKey(id));
    yield* fs
      .remove(path.join(config.stateDir, "bots", id), { recursive: true, force: true })
      .pipe(Effect.mapError(failed("Could not remove the imported workspace")));
    yield* changed;
  });
  channels.bindOrchestratorBotCreator(
    Effect.fn("OpenBotBots.createOrchestratorBot")(function* (preset) {
      const created = yield* actions
        .create({
          name: preset.name,
          title: preset.title,
          duties: preset.description,
        })
        .pipe(
          Effect.mapError(
            (error) => new OpenBotChannelError({ reason: "failed", message: error.message }),
          ),
        );
      for (const memory of preset.memories) {
        const trimmed = memory.trim();
        if (trimmed.length > 0) {
          channels.botMemories.createWithInclusion(created.id, trimmed, "essential");
        }
      }
      yield* PubSub.publish(channels.events, { type: "botMemories", botId: created.id });
      return { botId: created.id };
    }),
  );
  channels.bindMcpBotMutator({
    create: Effect.fn("OpenBotBots.mcpCreate")(function* (input) {
      const created = yield* actions
        .create({
          name: input.name,
          title: input.title,
          duties: input.description,
          ...(input.avatarSeed ? { avatarSeed: input.avatarSeed } : {}),
          ...(input.avatarHue !== undefined ? { avatarHue: input.avatarHue } : {}),
          ...(input.sectionId !== undefined ? { sectionId: input.sectionId } : {}),
          ...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
          runtimeMode: input.workspaceOnly === false ? "full-access" : "approval-required",
        })
        .pipe(
          Effect.mapError(
            (error) => new OpenBotChannelError({ reason: "failed", message: error.message }),
          ),
        );
      if (input.workspaceOnly !== false) {
        const stored = bots.get(created.id);
        if (stored) {
          bots.upsert({ ...stored, access: "workspace" });
          yield* PubSub.publish(channels.events, { type: "bots" });
        }
      }
      const summary = bots.list().find((item) => item.id === created.id);
      if (!summary) {
        return yield* new OpenBotChannelError({
          reason: "failed",
          message: `Created bot ${created.id} was not found in registry.`,
        });
      }
      return summary;
    }),
    update: Effect.fn("OpenBotBots.mcpUpdate")(function* (input) {
      const currentProfile = bots.profile(input.agentId);
      let nextModelSelection: ModelSelection | undefined;
      if (
        (input.model !== undefined || input.reasoningEffort !== undefined) &&
        currentProfile?.modelSelection
      ) {
        const baseSelection: ModelSelection = {
          ...currentProfile.modelSelection,
          ...(input.model !== undefined ? { model: input.model } : {}),
        };
        if (input.reasoningEffort !== undefined) {
          const optionId = bots.reasoningOptionId(baseSelection);
          nextModelSelection = {
            ...baseSelection,
            options: [
              ...(baseSelection.options ?? []).filter((opt) => opt.id !== optionId),
              { id: optionId, value: input.reasoningEffort },
            ],
          };
        } else {
          nextModelSelection = baseSelection;
        }
      }
      yield* actions
        .update({
          botId: input.agentId,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { duties: input.description } : {}),
          ...(nextModelSelection !== undefined ? { modelSelection: nextModelSelection } : {}),
        })
        .pipe(
          Effect.mapError(
            (error) => new OpenBotChannelError({ reason: "failed", message: error.message }),
          ),
        );
      const summary = bots.list().find((item) => item.id === input.agentId);
      if (!summary) {
        return yield* new OpenBotChannelError({
          reason: "not-found",
          message: `Unknown bot: ${input.agentId}`,
        });
      }
      return summary;
    }),
  });
  const transfer = yield* makeBotTransfer(channels, actions);
  return OpenBotBots.of({
    ...actions,
    ...(yield* makeBotInstallers(channels, actions, config.attachmentsDir, discard, fs)),
    transfer,
  });
});

export const layer = Layer.effect(OpenBotBots, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);
