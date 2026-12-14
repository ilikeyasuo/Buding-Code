import * as Hex from "effect/encoding/Hex";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { makeBotMessageActions } from "./BotMessageActions.ts";
import {
  OPENBOT_LOCAL_MEMBER_ID,
  AuthAccessWriteScope,
  type OpenBotChannel,
  type OpenBotChannelDraft,
  OpenBotChannelError,
  type OpenBotChannelErrorReason,
  type OpenBotChannelList,
  MessageId,
  ThreadId,
  type OpenBotUnreadMarker,
  type OpenBotUnreadChange,
  type OpenBotSidebarLayout,
  type OpenBotSidebarAction,
  type OpenBotSidebarPins,
  type OpenBotSidebarPinChange,
  type OpenBotSidebarPin,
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
  SidebarPinStore,
  OWNER_PIN_KEY,
  sidebarPinKey,
  SIDEBAR_PIN_LIMIT,
  CHANNEL_FOLDER_LIMIT,
  type ChannelCommand,
  type ChannelDraft,
  type RoutineSchedule,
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

const localViewer = { id: OPENBOT_LOCAL_MEMBER_ID, name: "You", admin: true };
export const ChannelViewer = Context.Reference<typeof localViewer>("openbot/ChannelViewer", {
  defaultValue: () => localViewer,
});

export const viewerForSession = Effect.fn("OpenBotChannelsApi.viewerForSession")(function* (
  session: AuthenticatedSession,
) {
  const admin = session.scopes.includes(AuthAccessWriteScope);
  if (session.subject == "desktop-bootstrap") return { ...localViewer, admin };
  // Pairing subjects identify an authentication method, not a person. Never publish session ids.
  const identity =
    session.proofKeyThumbprint !== undefined
      ? "key:" + session.proofKeyThumbprint
      : "session:" + session.sessionId;
  const bytes = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity)),
  );
  const digest = Hex.encode(new Uint8Array(bytes).subarray(0, 16));
  return {
    id: "member-" + digest,
    name: session.clientLabel ?? "Member " + digest.slice(0, 6),
    admin,
  };
});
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
    readonly unread: Stream.Stream<readonly OpenBotUnreadMarker[], OpenBotChannelError>;
    readonly changeUnread: (input: OpenBotUnreadChange) => Effect.Effect<void, OpenBotChannelError>;
    readonly layout: Stream.Stream<OpenBotSidebarLayout, OpenBotChannelError>;
    readonly changeLayout: (
      action: OpenBotSidebarAction,
    ) => Effect.Effect<OpenBotSidebarLayout, OpenBotChannelError>;
    readonly pins: Stream.Stream<OpenBotSidebarPins, OpenBotChannelError>;
    readonly changePin: (
      input: OpenBotSidebarPinChange,
    ) => Effect.Effect<OpenBotSidebarPins, OpenBotChannelError>;
    readonly agentMark: ReturnType<typeof makeBotMessageActions>["agentMark"];
    readonly messageState: ReturnType<typeof makeBotMessageActions>["messageState"];
    readonly changeMessage: ReturnType<typeof makeBotMessageActions>["changeMessage"];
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
    const { id, name } = yield* ChannelViewer;
    return yield* service.command(build(operationId), { id, name }).pipe(Effect.mapError(failed));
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

  const requireAdmin = ChannelViewer.pipe(
    Effect.filterOrFail(
      (viewer) => viewer.admin,
      () => failure("refused", "Only administrators can archive, restore or delete channels."),
    ),
  );
  const readPage = Effect.fn("OpenBotChannelsApi.readPage")(function* (
    channelId: string,
    before?: number,
  ) {
    const viewer = yield* ChannelViewer;
    const page = yield* attempt(() => service.page(channelId, before));
    return {
      ...page,
      messages: page.messages.map((entry) =>
        entry.author.kind == "member" ? { ...entry, own: entry.author.id == viewer.id } : entry,
      ),
    };
  });

  const pinStore = new SidebarPinStore(path.join(config.stateDir, "openbot-sidebar-pins.json"));
  const loadPins = yield* Effect.cached(pinStore.load().pipe(Effect.mapError(failed)));
  const pinLock = yield* Semaphore.make(1);
  const db = channels.database.connection;
  db.exec(`CREATE TABLE IF NOT EXISTS t3_bot_unread (
    member_id TEXT NOT NULL,bot_id TEXT NOT NULL,thread_id TEXT NOT NULL,message_id TEXT NOT NULL,token TEXT NOT NULL,
    PRIMARY KEY(member_id, thread_id)
  )`);
  const unreadLock = yield* Semaphore.make(1);
  // T3 grants host management to the owner's paired devices. Other members keep separate lists.
  const preferenceKey = Effect.map(ChannelViewer, (viewer) =>
    viewer.admin ? OWNER_PIN_KEY : viewer.id,
  );
  const pinsFor = (key: string): OpenBotSidebarPins => {
    const { items, folderItems = [], updatedAt } = pinStore.snapshot(key);
    // A removed bot can be restored. Only validate new pins so edits don't erase its position.
    return { items, folderItems, updatedAt };
  };
  const exists = (item: OpenBotSidebarPin) =>
    item.kind == "agent" ? channels.bots.has(item.id) : service.store.exists(item.id);
  return OpenBotChannelsApi.of({
    unread: Stream.unwrap(
      Effect.gen(function* () {
        const key = yield* preferenceKey;
        return changes(
          (event) => event.type == "botUnread" && event.key == key,
          attempt(() =>
            db
              .prepare(
                "SELECT bot_id,thread_id,message_id,token FROM t3_bot_unread WHERE member_id=? ORDER BY rowid DESC",
              )
              .all(key)
              .map((row) => ({
                botId: String(row.bot_id),
                threadId: ThreadId.make(String(row.thread_id)),
                messageId: MessageId.make(String(row.message_id)),
                token: String(row.token),
              })),
          ),
        );
      }),
    ),
    changeUnread: Effect.fn("OpenBotChannelsApi.changeUnread")(function* (input) {
      const key = yield* preferenceKey;
      const { botId, threadId } = input;
      if (input._tag == "read") {
        const cleared = yield* attempt(() =>
          db
            .prepare(
              "DELETE FROM t3_bot_unread WHERE member_id=? AND bot_id=? AND thread_id=? AND token=?",
            )
            .run(key, botId, threadId, input.token),
        );
        if (!cleared.changes) return;
      } else {
        const bot = channels.bots.get(botId);
        if (!bot) return yield* failure("not-found", "Unknown bot.");
        const ref = input.messageId;
        const chat = yield* threads
          .chatMessages(bot.projectId, threadId, ref ? [ref] : "latest")
          .pipe(Effect.mapError((error) => failure("failed", error.reason)));
        if (!chat) return yield* failure("not-found", "This conversation is no longer available.");
        const first = ref
          ? chat.messages.find((item) => item.id == ref)
          : chat.messages.findLast((item) => item.author == "assistant");
        if (!first) {
          if (!ref) return;
          return yield* failure("not-found", "This message is no longer available.");
        }
        const token = yield* random.uuidV4();
        yield* attempt(() =>
          db
            .prepare(
              "INSERT OR REPLACE INTO t3_bot_unread(member_id,bot_id,thread_id,message_id,token) VALUES(?,?,?,?,?)",
            )
            .run(key, botId, threadId, first.id, token),
        );
      }
      yield* PubSub.publish(channels.events, { type: "botUnread", key });
    }, unreadLock.withPermits(1)),
    layout: changes(
      (event) => event.type == "sidebarLayout",
      Effect.sync(() => channels.sidebar.getSnapshot()),
    ),
    changeLayout: Effect.fn("OpenBotChannelsApi.changeLayout")((action) =>
      channels.sidebar.mutate(action, channels.sidebarChatIds()).pipe(Effect.mapError(failed)),
    ),
    pins: Stream.unwrap(
      Effect.gen(function* () {
        yield* loadPins;
        const key = yield* preferenceKey;
        return changes(
          (event) => event.type == "sidebarPins" && event.key == key,
          Effect.sync(() => pinsFor(key)),
        );
      }),
    ),
    changePin: Effect.fn("OpenBotChannelsApi.changePin")(function* ({
      change,
    }: OpenBotSidebarPinChange) {
      yield* loadPins;
      const key = yield* preferenceKey;
      if (change._tag == "seed") {
        yield* pinStore
          .seed(key, change.items.filter(exists), undefined, change.folderItems.filter(exists))
          .pipe(Effect.mapError(failed));
      } else {
        const current = pinsFor(key);
        const items = [...current.items],
          folderItems = [...current.folderItems];
        const list = change._tag == "set" && change.folder ? folderItems : items;
        const index = list.findIndex((pin) => sidebarPinKey(pin) == sidebarPinKey(change.item));
        if (change._tag == "move") {
          const target = list.findIndex(
            (pin) => sidebarPinKey(pin) == sidebarPinKey(change.target),
          );
          if (index < 0 || target < 0 || index == target) return current;
          list.splice(index, 1);
          list.splice(target, 0, change.item);
        } else if (change.pinned) {
          if (index >= 0) return current;
          if (!exists(change.item))
            return yield* failure("not-found", "The conversation is no longer available.");
          if (list.length >= SIDEBAR_PIN_LIMIT)
            return yield* failure("failed", "The pin list is full.");
          list.push(change.item);
        } else {
          if (index < 0) return current;
          list.splice(index, 1);
        }
        yield* pinStore.set(key, items, undefined, folderItems).pipe(Effect.mapError(failed));
      }
      yield* PubSub.publish(channels.events, { type: "sidebarPins", key });
      return pinsFor(key);
    }, pinLock.withPermits(1)),
    ...makeBotMessageActions(channels, threads, ChannelViewer, random, changes),
    list: changes(
      (event) => event.type == "changed" || event.type == "bots",
      Effect.flatMap(ChannelViewer, (viewer) =>
        attempt((): OpenBotChannelList => ({
          // Clients open a member's work in the channel as its T3 thread, not OpenBot's.
          channels: service.store.list(viewer.id).map((summary) => ({
            ...summary,
            threads: (summary.threads ?? []).flatMap((thread) => {
              const link = channels.links.get(thread.threadId);
              return link ? [{ agentId: thread.agentId, threadId: link.t3ThreadId }] : [];
            }),
          })),
        })),
      ),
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
              Effect.suspend(() => known(channelId)).pipe(Effect.andThen(readPage(channelId))),
            ),
          ),
        ),
      ),
    older: Effect.fn("OpenBotChannelsApi.older")(function* (channelId, beforeSequence) {
      yield* known(channelId);
      return yield* readPage(channelId, beforeSequence);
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
      yield* requireAdmin;
      yield* known(channelId);
      yield* command((operationId) => ({ type: "archive", operationId, channelId }));
    }),
    restore: Effect.fn("OpenBotChannelsApi.restore")(function* (channelId) {
      yield* requireAdmin;
      yield* known(channelId);
      yield* command((operationId) => ({ type: "restore", operationId, channelId }));
    }),
    remove: Effect.fn("OpenBotChannelsApi.remove")(function* (channelId) {
      yield* requireAdmin;
      yield* known(channelId);
      yield* service.deleteChannel(channelId).pipe(Effect.mapError(failed));
      yield* channels.sidebar.removeAgent(channelId).pipe(Effect.mapError(failed));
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
        const { id, name } = yield* ChannelViewer;
        return yield* service
          .clearContext(
            channelId,
            { id, name },
            {
              busy: () => busy,
              end: (threadIds) =>
                Effect.sync(() => {
                  for (const threadId of threadIds) channels.links.retire(threadId);
                }),
            },
          )
          .pipe(Effect.mapError(failed));
      }
      if (input.action == "delete-history") {
        return yield* service
          .deleteHistory(channelId, {
            busy: () => busy,
            forget: (forgotten) =>
              Effect.forEach(forgotten, (thread) => channels.clearThreadHistory(thread.threadId), {
                discard: true,
              }),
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
      const viewer = yield* ChannelViewer;
      yield* service
        .deleteMessage({ channelId, messageId }, { memberId: viewer.id, deleteAny: viewer.admin })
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
