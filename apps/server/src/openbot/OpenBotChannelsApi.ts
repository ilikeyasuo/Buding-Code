// What the person does with channels from a client: the vendored channel service's calls, with
// T3's errors and change streams. Single user: the person is always the local owner.
import {
  OPENBOT_LOCAL_MEMBER_ID,
  type OpenBotChannel,
  type OpenBotChannelDraft,
  OpenBotChannelError,
  type OpenBotChannelErrorReason,
  type OpenBotChannelList,
  type OpenBotChannelPage,
  type OpenBotChannelSendInput,
  type OpenBotChannelTaskInput,
  type OpenBotChannelContextInput,
  type OpenBotChannelImageInput,
  type OpenBotChannelMemories,
  type OpenBotChannelMemoryInput,
  type OpenBotChannelFolderList,
  type OpenBotChannelFolderInput,
  type OpenBotChannelFolderChange,
  type OpenBotChannelRoutineList,
  type OpenBotChannelRoutineInput,
  type OpenBotChannelRoutineRunsInput,
  type OpenBotChannelRoutineRuns,
  type ChatAttachment,
} from "@t3tools/contracts";
import {
  type AttachmentSummary,
  CHANNEL_FOLDER_LIMIT,
  type ChannelCommand,
  type ChannelDraft,
  type RoutineSchedule,
  channelFailure,
  channelFolderCoverage,
  folderInside,
} from "@t3tools/openbot-vendor";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { ChannelThreads } from "./ChannelThreads.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import type { ChannelEvent } from "./channelHooks.ts";

const LOCAL_PERSON = { id: OPENBOT_LOCAL_MEMBER_ID, name: "You" } as const;
/** Streaming replies change a channel many times a second; clients get at most this often. */
const PUSH_INTERVAL = Duration.millis(100);

const failure = (reason: OpenBotChannelErrorReason, message: string) =>
  new OpenBotChannelError({ reason, message });

const stated = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const failed = (error: { readonly cause: unknown }) => failure("failed", stated(error.cause));

const toDraft = (draft: OpenBotChannelDraft): ChannelDraft => ({
  name: draft.name,
  title: draft.title,
  instructions: draft.instructions,
  members: draft.members.map((member) => ({ agentId: member.agentId })),
  leadAgentId: draft.leadAgentId,
  ...(draft.isolated === undefined ? {} : { isolated: draft.isolated }),
  ...(draft.browser === undefined ? {} : { browser: draft.browser }),
  ...(draft.icon === undefined ? {} : { icon: draft.icon }),
});

export class OpenBotChannelsApi extends Context.Service<
  OpenBotChannelsApi,
  {
    /** Every channel, archived ones included, then again whenever one changes. */
    readonly list: Stream.Stream<OpenBotChannelList, OpenBotChannelError>;
    /** The channel's latest page, then again whenever the channel changes. */
    readonly page: (channelId: string) => Stream.Stream<OpenBotChannelPage, OpenBotChannelError>;
    readonly older: (
      channelId: string,
      beforeSequence: number,
    ) => Effect.Effect<OpenBotChannelPage, OpenBotChannelError>;
    readonly save: (input: {
      readonly channelId?: string | undefined;
      readonly draft: OpenBotChannelDraft;
    }) => Effect.Effect<OpenBotChannel, OpenBotChannelError>;
    readonly archive: (channelId: string) => Effect.Effect<void, OpenBotChannelError>;
    readonly restore: (channelId: string) => Effect.Effect<void, OpenBotChannelError>;
    readonly remove: (channelId: string) => Effect.Effect<void, OpenBotChannelError>;
    readonly send: (input: OpenBotChannelSendInput) => Effect.Effect<void, OpenBotChannelError>;
    readonly task: (input: OpenBotChannelTaskInput) => Effect.Effect<void, OpenBotChannelError>;
    /** The channel's memories, then again whenever they change. */
    readonly memories: (
      channelId: string,
    ) => Stream.Stream<OpenBotChannelMemories, OpenBotChannelError>;
    readonly memory: (input: OpenBotChannelMemoryInput) => Effect.Effect<void, OpenBotChannelError>;
    readonly folders: (
      channelId: string,
    ) => Effect.Effect<OpenBotChannelFolderList, OpenBotChannelError>;
    readonly folder: (
      input: OpenBotChannelFolderInput,
    ) => Effect.Effect<OpenBotChannelFolderChange, OpenBotChannelError>;
    readonly routines: (
      channelId: string,
    ) => Stream.Stream<OpenBotChannelRoutineList, OpenBotChannelError>;
    readonly routine: (
      input: OpenBotChannelRoutineInput,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly routineRuns: (
      input: OpenBotChannelRoutineRunsInput,
    ) => Effect.Effect<OpenBotChannelRoutineRuns, OpenBotChannelError>;
    readonly setImage: (
      input: OpenBotChannelImageInput,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly context: (
      input: OpenBotChannelContextInput,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly read: (
      channelId: string,
      throughSequence: number,
    ) => Effect.Effect<void, OpenBotChannelError>;
    readonly deleteMessage: (
      channelId: string,
      messageId: string,
    ) => Effect.Effect<void, OpenBotChannelError>;
  }
>()("t3/openbot/OpenBotChannelsApi") {}

const previewKindOf = (mimeType: string): AttachmentSummary["previewKind"] =>
  mimeType.startsWith("image/")
    ? "image"
    : mimeType == "application/pdf"
      ? "pdf"
      : mimeType.startsWith("text/")
        ? "text"
        : "none";

const make = Effect.gen(function* () {
  const channels = yield* OpenBotChannels;
  const { service } = channels;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ChannelThreads;
  const config = yield* ServerConfig.ServerConfig;
  const { attachmentsDir } = config;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folderLock = yield* Semaphore.make(1);
  const claiming = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | DocumentText.DocumentText
  >();
  // A send claims its uploads first; the channel layer then asks for them by id as it commits.
  const claimed = new Map<string, AttachmentSummary & { path: string }>();
  channels.mailbox.channelUploads = (ids) => ids.flatMap((id) => claimed.get(id) ?? []);
  const uploadOf = (attachment: ChatAttachment) => {
    const path = resolveAttachmentPath({ attachmentsDir, attachment });
    if (path === null) return [];
    return [
      {
        id: attachment.id,
        name: attachment.name,
        size: attachment.sizeBytes,
        kind: attachment.type == "image" ? ("image" as const) : ("file" as const),
        mimeType: attachment.mimeType,
        previewKind: previewKindOf(attachment.mimeType),
        previewUrl: null,
        path,
      },
    ];
  };

  const known = (channelId: string) =>
    service.store.exists(channelId)
      ? Effect.succeed(channelId)
      : Effect.fail(failure("not-found", `No channel ${channelId}.`));

  const command = Effect.fn("OpenBotChannelsApi.command")(function* (
    build: (operationId: string) => ChannelCommand,
  ) {
    const operationId = yield* random.uuidV4();
    return yield* service.command(build(operationId), LOCAL_PERSON).pipe(Effect.mapError(failed));
  });

  // Coalesces bursts of changes into one read at most every PUSH_INTERVAL, always ending on the
  // latest state, so a streaming reply never floods the socket.
  const changes = <A>(
    relevant: (event: ChannelEvent) => boolean,
    read: Effect.Effect<A, OpenBotChannelError>,
  ): Stream.Stream<A, OpenBotChannelError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(channels.events);
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(relevant),
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.throttle({
              cost: () => 1,
              units: 1,
              duration: PUSH_INTERVAL,
              strategy: "shape",
            }),
            Stream.mapEffect(() => read),
          ),
        );
      }),
    );

  // The T3 threads the channel's bots work it in, as OpenBot's per-member contexts name them.
  const memberThreads = (contexts: ReadonlyArray<{ agentId: string; threadId: string }>) =>
    contexts.flatMap((context) => {
      const link = channels.links.get(context.threadId);
      return link ? [{ ...context, t3ThreadId: link.t3ThreadId }] : [];
    });
  const anyBusy = (contexts: ReadonlyArray<{ agentId: string; threadId: string }>) =>
    Effect.forEach(memberThreads(contexts), (thread) => threads.busy(thread.t3ThreadId)).pipe(
      Effect.map((busy) => busy.some(Boolean)),
      Effect.mapError((error) => failure("failed", error.reason)),
    );
  const WAIT_FOR_BOTS = "Wait for the bots in this channel to finish first.";

  const attempt = <A>(read: () => A) =>
    Effect.try({ try: read, catch: (cause) => failure("failed", stated(cause)) });

  const isDirectory = (target: string) =>
    fs.stat(target).pipe(
      Effect.map((info) => info.type == "Directory"),
      Effect.orElseSucceed(() => false),
    );
  const realFolder = (target: string) =>
    fs.realPath(target).pipe(Effect.orElseSucceed(() => path.resolve(target)));
  const folderList = (folders: ReadonlyArray<string>): Effect.Effect<OpenBotChannelFolderList> =>
    Effect.forEach(folders, (folderPath) =>
      isDirectory(folderPath).pipe(Effect.map((found) => ({ path: folderPath, found }))),
    ).pipe(Effect.map((items) => ({ folders: items })));
  const isProtectedFolder = Effect.fn("OpenBotChannelsApi.isProtectedFolder")(function* (
    target: string,
    memberIds: ReadonlyArray<string>,
  ) {
    if (path.parse(target).root == target) return true;
    const memberSet = new Set(memberIds);
    const workspaces = channels.bots
      .all()
      .filter((bot) => memberSet.has(bot.id) && bot.workspacePath.length > 0)
      .map((bot) => bot.workspacePath);
    const [stateRoot, ...memberRoots] = yield* Effect.forEach(
      [config.stateDir, ...workspaces],
      realFolder,
    );
    if (stateRoot === undefined) return true;
    return (
      folderInside(stateRoot, target) ||
      folderInside(target, stateRoot) ||
      memberRoots.some((root) => folderInside(target, root) || folderInside(root, target))
    );
  });

  return OpenBotChannelsApi.of({
    list: changes(
      (event) => event.type == "changed" || event.type == "bots",
      attempt((): OpenBotChannelList => ({
        // Clients open a member's work in the channel as its T3 thread, not OpenBot's.
        channels: service.store.list(OPENBOT_LOCAL_MEMBER_ID).map((summary) => ({
          ...summary,
          threads: (summary.threads ?? []).flatMap((thread) => {
            const link = channels.links.get(thread.threadId);
            return link ? [{ agentId: thread.agentId, threadId: link.t3ThreadId }] : [];
          }),
        })),
      })),
    ),
    page: (channelId) =>
      Stream.unwrap(
        known(channelId).pipe(
          Effect.as(
            changes(
              (event) =>
                (event.type == "changed" && event.channelId == channelId) ||
                event.type == "queue" ||
                event.type == "bots",
              Effect.suspend(() => known(channelId)).pipe(
                Effect.andThen(attempt(() => service.page(channelId))),
              ),
            ),
          ),
        ),
      ),
    older: Effect.fn("OpenBotChannelsApi.older")(function* (channelId, beforeSequence) {
      yield* known(channelId);
      return yield* attempt(() => service.page(channelId, beforeSequence));
    }),
    save: Effect.fn("OpenBotChannelsApi.save")(function* (input) {
      if (input.channelId !== undefined) yield* known(input.channelId);
      const channelId = input.channelId ?? `channel-${yield* random.uuidV4()}`;
      const saved = yield* command((operationId) => ({
        type: "save",
        operationId,
        channelId,
        draft: toDraft(input.draft),
        ...(input.channelId === undefined ? {} : { update: true }),
      }));
      return saved ?? service.store.get(channelId);
    }),
    archive: Effect.fn("OpenBotChannelsApi.archive")(function* (channelId) {
      yield* known(channelId);
      yield* command((operationId) => ({ type: "archive", operationId, channelId }));
    }),
    restore: Effect.fn("OpenBotChannelsApi.restore")(function* (channelId) {
      yield* known(channelId);
      yield* command((operationId) => ({ type: "restore", operationId, channelId }));
    }),
    remove: Effect.fn("OpenBotChannelsApi.remove")(function* (channelId) {
      yield* known(channelId);
      yield* service.deleteChannel(channelId).pipe(Effect.mapError(failed));
    }),
    send: Effect.fn("OpenBotChannelsApi.send")(function* (input) {
      yield* known(input.channelId);
      const uploads = yield* claimPendingAttachments({
        threadId: `openbot-${input.channelId}`,
        attachments: input.attachments,
      }).pipe(
        Effect.provide(claiming),
        Effect.mapError((error) => failure("failed", error.message)),
      );
      const ready = uploads.attachments.flatMap(uploadOf);
      for (const upload of ready) claimed.set(upload.id, upload);
      yield* command((operationId) => ({
        type: "send",
        operationId,
        channelId: input.channelId,
        text: input.text,
        recipientAgentId: input.recipientAgentId,
        replyToMessageId: input.replyToMessageId,
        attachmentDraftIds: ready.map((upload) => upload.id),
      })).pipe(
        Effect.tapError(() =>
          releaseClaimedAttachments(uploads.claimedPaths).pipe(Effect.provide(claiming)),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            for (const upload of ready) claimed.delete(upload.id);
          }),
        ),
      );
    }),
    task: Effect.fn("OpenBotChannelsApi.task")(function* (input) {
      yield* known(input.channelId);
      yield* command((operationId) => ({
        type: input.action,
        operationId,
        channelId: input.channelId,
        taskId: input.taskId,
        recipientAgentId: input.recipientAgentId,
      }));
    }),
    memories: (channelId) =>
      Stream.unwrap(
        known(channelId).pipe(
          Effect.as(
            changes(
              (event) => event.type == "memories" && event.channelId == channelId,
              attempt((): OpenBotChannelMemories => ({
                memories: service.listMemories(channelId).map((memory) => ({
                  id: memory.id,
                  text: memory.text,
                  origin: memory.origin,
                  createdAt: memory.createdAt,
                  updatedAt: memory.updatedAt,
                })),
              })),
            ),
          ),
        ),
      ),
    memory: Effect.fn("OpenBotChannelsApi.memory")(function* (input) {
      const channelId = yield* known(input.channelId);
      const change = input.change;
      yield* attempt(() => {
        if (change._tag == "create") service.createMemory({ channelId, text: change.text });
        else if (change._tag == "update")
          service.updateMemory({ channelId, memoryId: change.memoryId, text: change.text });
        else if (change._tag == "delete")
          service.deleteMemory({ channelId, memoryId: change.memoryId });
        else service.clearMemories(channelId);
      });
    }),
    folders: Effect.fn("OpenBotChannelsApi.folders")(function* (channelId) {
      yield* known(channelId);
      const channel = yield* attempt(() => service.store.get(channelId));
      return yield* folderList(channel.folders ?? []);
    }),
    folder: Effect.fn("OpenBotChannelsApi.folder")(function* ({ channelId, change }) {
      return yield* folderLock.withPermits(1)(
        Effect.gen(function* () {
          yield* known(channelId);
          const channel = yield* attempt(() => service.store.get(channelId));
          const current = channel.folders ?? [];
          if (change._tag == "remove") {
            if (!current.includes(change.path)) {
              return {
                _tag: "removed" as const,
                path: change.path,
                list: yield* folderList(current),
              };
            }
            const updated = yield* service
              .setFolders(
                channelId,
                current.filter((folderPath) => folderPath != change.path),
              )
              .pipe(Effect.mapError(failed));
            return {
              _tag: "removed" as const,
              path: change.path,
              list: yield* folderList(updated.folders ?? []),
            };
          }
          if (!(yield* isDirectory(change.path))) {
            return {
              _tag: "refused" as const,
              path: change.path,
              refusal: "missing" as const,
              list: yield* folderList(current),
            };
          }
          const resolved = yield* realFolder(change.path);
          const covering = channelFolderCoverage(resolved, current);
          if (covering !== null) {
            return {
              _tag: "covered" as const,
              path: resolved,
              folder: covering,
              list: yield* folderList(current),
            };
          }
          if (
            yield* isProtectedFolder(
              resolved,
              channel.members.map((member) => member.agentId),
            )
          ) {
            return {
              _tag: "refused" as const,
              path: resolved,
              refusal: "protected" as const,
              list: yield* folderList(current),
            };
          }
          const kept = current.filter((existing) => !folderInside(resolved, existing));
          if (kept.length >= CHANNEL_FOLDER_LIMIT) {
            return {
              _tag: "refused" as const,
              path: resolved,
              refusal: "limit" as const,
              list: yield* folderList(current),
            };
          }
          const replaced = current.filter((existing) => !kept.includes(existing));
          const updated = yield* service
            .setFolders(channelId, [...kept, resolved])
            .pipe(Effect.mapError(failed));
          return {
            _tag: "added" as const,
            path: resolved,
            replaced,
            list: yield* folderList(updated.folders ?? []),
          };
        }),
      );
    }),
    routines: (channelId) =>
      changes(
        (event) => event.type == "routines" && event.channelId == channelId,
        known(channelId).pipe(
          Effect.andThen(
            attempt(() => ({
              routines: channels.routines.list(channelId),
              timezone: channels.routines.timezone(),
            })),
          ),
        ),
      ),
    routine: Effect.fn("OpenBotChannelsApi.routine")(function* ({ channelId, change }) {
      yield* known(channelId);
      if (change._tag == "test") {
        yield* channels.routines.test(channelId, change.routineId).pipe(Effect.mapError(failed));
        return;
      }
      yield* attempt(() => {
        if (change._tag == "create") {
          channels.routines.create({
            channelId,
            name: change.name,
            instruction: change.instruction,
            active: change.active,
            timezone: change.timezone ?? channels.routines.timezone(),
            schedule: change.schedule as RoutineSchedule,
            ...(change.limitPolicy === undefined ? {} : { limitPolicy: change.limitPolicy }),
            ...(change.missedPolicy === undefined ? {} : { missedPolicy: change.missedPolicy }),
          });
        } else if (change._tag == "update") {
          channels.routines.update({
            channelId,
            routineId: change.routineId,
            ...(change.name === undefined ? {} : { name: change.name }),
            ...(change.instruction === undefined ? {} : { instruction: change.instruction }),
            ...(change.active === undefined ? {} : { active: change.active }),
            ...(change.schedule === undefined
              ? {}
              : { schedule: change.schedule as RoutineSchedule }),
            ...(change.limitPolicy === undefined ? {} : { limitPolicy: change.limitPolicy }),
            ...(change.missedPolicy === undefined ? {} : { missedPolicy: change.missedPolicy }),
          });
        } else {
          channels.routines.delete(channelId, change.routineId);
        }
      });
    }),
    routineRuns: Effect.fn("OpenBotChannelsApi.routineRuns")(function* (input) {
      yield* known(input.channelId);
      const runs = yield* attempt(() =>
        channels.routines.listRuns(input.channelId, input.routineId, input.limit),
      );
      return { runs };
    }),
    setImage: Effect.fn("OpenBotChannelsApi.setImage")(function* (input) {
      const channelId = yield* known(input.channelId);
      const image =
        input.image === null
          ? null
          : { mimeType: input.image.mimeType, bytes: Buffer.from(input.image.base64, "base64") };
      yield* service.setImage(channelId, image).pipe(Effect.mapError(failed));
    }),
    context: Effect.fn("OpenBotChannelsApi.context")(function* (input) {
      const channelId = yield* known(input.channelId);
      const contexts = yield* attempt(() => service.store.contexts(channelId));
      const busy = yield* anyBusy(contexts);
      if (input.action == "new-conversation") {
        return yield* service
          .clearContext(channelId, LOCAL_PERSON, {
            busy: () => busy,
            end: (threadIds) =>
              Effect.sync(() => {
                for (const threadId of threadIds) channels.links.retire(threadId);
              }),
          })
          .pipe(Effect.mapError(failed));
      }
      if (input.action == "delete-history") {
        return yield* service
          .deleteHistory(channelId, {
            busy: () => busy,
            forget: (forgotten) =>
              Effect.forEach(
                memberThreads(forgotten),
                (thread) =>
                  threads.remove(thread.t3ThreadId).pipe(
                    Effect.andThen(Effect.sync(() => channels.links.retire(thread.threadId))),
                    Effect.mapError((error) => channelFailure(error.reason)),
                  ),
                { discard: true },
              ),
          })
          .pipe(Effect.mapError(failed));
      }
      const targets = memberThreads(
        yield* service.compactTargets(channelId).pipe(Effect.mapError(failed)),
      );
      if (busy || service.compactionBlocked(channelId))
        return yield* failure("refused", WAIT_FOR_BOTS);
      if (targets.length == 0)
        return yield* failure("refused", "No bot has a conversation here to compact yet.");
      const operationId = yield* random.uuidV4();
      yield* Effect.forEach(
        targets,
        (target) =>
          threads.compact({
            key: `openbot-compact:${operationId}:${target.t3ThreadId}`,
            threadId: target.t3ThreadId,
          }),
        { discard: true },
      ).pipe(Effect.mapError((error) => failure("failed", error.reason)));
    }),
    read: Effect.fn("OpenBotChannelsApi.read")(function* (channelId, throughSequence) {
      yield* known(channelId);
      yield* command((operationId) => ({ type: "read", operationId, channelId, throughSequence }));
    }),
    deleteMessage: Effect.fn("OpenBotChannelsApi.deleteMessage")(function* (channelId, messageId) {
      yield* known(channelId);
      yield* service
        .deleteMessage(
          { channelId, messageId },
          { memberId: OPENBOT_LOCAL_MEMBER_ID, deleteAny: true },
        )
        .pipe(
          Effect.mapError((error) =>
            error._tag == "MessageDeleteRefused"
              ? failure(
                  error.reason == "not-found" ? "not-found" : "refused",
                  error.reason == "busy"
                    ? "The message's task is still running."
                    : "This message cannot be deleted.",
                )
              : failed(error),
          ),
        );
    }),
  });
});

export const layer = Layer.effect(OpenBotChannelsApi, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);
