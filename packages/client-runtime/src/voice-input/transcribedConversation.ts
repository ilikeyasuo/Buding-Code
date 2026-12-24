import {
  isOwnOpenBotMessage,
  openBotDictatedReply,
  type OpenBotChannelPage,
} from "@t3tools/contracts/openbotChannels";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, type M } from "gt-i18n";
import type { createReadAloudController } from "../readAloud.ts";
import type { EnvironmentThreadStructure } from "../state/models.ts";
import type { VoiceDraftSnapshot } from "./controller.ts";
import { dictatedBotProgress, dictatedBotReply } from "./dictatedReply.ts";
import { createVoiceConversation } from "./liveConversation.ts";

export type VoiceReplySource =
  | { readonly thread: Atom.Atom<EnvironmentThreadStructure | null>; readonly messageId: string }
  | {
      readonly channel: Atom.Atom<AsyncResult.AsyncResult<OpenBotChannelPage, unknown>>;
      readonly afterSequence: number;
    };

export type ConversationInput = {
  readonly scope: string;
  readonly settings: ReadAloudSettings;
  readonly send: (text: string) => Promise<VoiceReplySource | null>;
};

export type VoiceTurn = {
  readonly duringReply?: boolean;
  readonly sample: (durationMillis: number, decibels: number) => void;
  readonly fail: (error: string, empty: boolean, released: Promise<void> | undefined) => void;
};

type Reply = { readonly id: string; readonly text: string };

export function followDictatedReply(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly source: VoiceReplySource;
  readonly done: (answer: Reply | null) => void;
  readonly update?: (reply: Reply) => void;
}) {
  const { source, registry, update } = options;
  let unsubscribe: () => void;
  const done = (reply: Reply | null) => {
    unsubscribe();
    options.done(reply);
  };
  if ("thread" in source) {
    const check = (detail: EnvironmentThreadStructure | null) => {
      if (!detail) return;
      const result = dictatedBotReply(detail.projection, source.messageId);
      if (result) return done(result.answer);
      if (!update) return;
      const progress = dictatedBotProgress(detail.projection, source.messageId);
      if (progress) update(progress);
    };
    unsubscribe = registry.subscribe(source.thread, check);
    check(registry.get(source.thread));
    return unsubscribe;
  }

  const check = (result: AsyncResult.AsyncResult<OpenBotChannelPage, unknown>) => {
    if (!AsyncResult.isSuccess(result)) return;
    const page = result.value;
    const sent = page.messages.find(
      (message) => message.sequence > source.afterSequence && isOwnOpenBotMessage(message),
    );
    if (!sent) return;
    const reply = openBotDictatedReply(page, sent.id);
    if (reply) {
      const entry = reply.answer;
      done(entry && { id: entry.id, text: entry.message.text });
    } else if (update && sent.taskId) {
      const entry = page.messages.findLast(
        (message) =>
          message.taskId == sent.taskId &&
          message.author.kind == "agent" &&
          !message.superseded &&
          message.message.status == "streaming" &&
          !message.message.itemType,
      );
      if (entry) update({ id: entry.id, text: entry.message.text });
    }
  };
  unsubscribe = registry.subscribe(source.channel, check);
  check(registry.get(source.channel));
  return unsubscribe;
}

/** The platform recorder owns permission, transcription, routing and the metering clock. */
export function createTranscribedConversation(options: {
  readonly current: () => ConversationInput;
  readonly canListenDuringPlayback?: boolean;
  readonly now: () => number;
  readonly resolve: M;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly player: ReturnType<typeof createReadAloudController>;
  readonly session: {
    readonly recordingReleased: () => Promise<void> | undefined;
    readonly setOwnerFocused: (key: string, value: boolean) => void;
    readonly start: (target: {
      readonly ownerKey: string;
      readonly label: string;
      readonly readDraft: () => VoiceDraftSnapshot;
      readonly commitDraft: (text: string) => void;
      readonly turn: VoiceTurn;
    }) => Promise<void>;
    readonly cancel: (key: string) => void;
    readonly stop: () => void;
  };
}) {
  const { current, registry, player, session } = options;
  let pending: (() => void) | undefined;
  let ownerKey = "";
  let focusedScope: string | null = null;
  let revision = 0;
  let recording = 0;

  function clear() {
    revision++;
    pending?.();
    pending = undefined;
  }

  function follow(source: VoiceReplySource, live = false) {
    clear();
    const { scope, settings } = current();
    if (!live && (!settings.readReplies || settings.provider == "off")) return;
    const sentAt = options.now();
    const done = (answer: { readonly id: string; readonly text: string } | null) => {
      clear();
      const reply = answer && { id: scope + answer.id, text: answer.text };
      if (live) {
        call.reply(reply);
      } else if (reply && options.now() - sentAt < 10 * 60_000 && current().settings.readReplies) {
        void player.start(reply.id, reply.text, current().settings);
      }
    };

    pending = followDictatedReply({
      registry,
      source,
      done,
      ...(live
        ? { update: (reply) => call.update({ id: scope + reply.id, text: reply.text }) }
        : {}),
    });
  }

  function cancelRecording() {
    if (!ownerKey) return;
    recording++;
    session.cancel(ownerKey);
    session.setOwnerFocused(ownerKey, false);
    ownerKey = "";
  }

  const duplex = { pause: player.pause, resume: () => void player.resume(), cancelRecording };
  const call = createVoiceConversation({
    get duplex() {
      return options.canListenDuringPlayback && current().settings.interruptions
        ? duplex
        : undefined;
    },
    resolve: options.resolve,
    get pauseMs() {
      return current().settings.turnPauseMs;
    },
    async listen(duringReply) {
      const own = ++recording;
      if (!duringReply) player.stop();
      ownerKey = current().scope + "voice-call";
      session.setOwnerFocused(ownerKey, true);
      await session.start({
        ownerKey,
        label: options.resolve(msg("Voice conversation")),
        readDraft: () => ({ ownerKey, text: "", selection: { start: 0, end: 0 } }),
        async commitDraft(text) {
          // Transcription completes before the native recorder releases the shared session.
          await session.recordingReleased();
          if (own == recording) await call.hear(text);
        },
        turn: {
          duringReply: duringReply == true,
          sample: call.sample,
          async fail(error, empty, released) {
            await released;
            if (own != recording) return;
            if (empty) await call.hear("");
            else call.fail(error);
          },
        },
      });
      // The user can release push-to-talk before native permission or recorder setup finishes.
      if (own == recording && call.getSnapshot().phase == "sending") session.stop();
    },
    cancel() {
      clear();
      cancelRecording();
    },
    finish: () => session.stop(),
    async send(text) {
      const own = revision;
      const source = await current().send(text);
      if (source && own == revision) follow(source, true);
      return source != null;
    },
    async speak(id, text) {
      await player.start(id, text, current().settings);
      const result = player.getSnapshot();
      if (result.id == id && result.status == "error" && result.error) call.fail(result.error);
    },
    stopSpeaking: player.stop,
  });

  return {
    ...call,
    enter(scope: string) {
      focusedScope = scope;
    },
    dictated(source: VoiceReplySource | null, scope: string) {
      if (scope != focusedScope || call.getSnapshot().phase != "closed") return;
      if (source) follow(source);
      else clear();
    },
    leave(scope: string) {
      focusedScope = null;
      clear();
      call.end();
      if (player.getSnapshot().id?.startsWith(scope)) player.stop();
    },
  };
}
