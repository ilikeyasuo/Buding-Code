import { useAtomValue } from "@effect/atom-react";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannel, OpenBotChannelMessage } from "@t3tools/contracts/openbotChannels";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH } from "@t3tools/contracts/openbotChannels";
import { leadingAddress } from "@t3tools/shared/chat-tag-references";
import {
  channelMessageCopyText,
  serializeChannelCitations,
} from "@t3tools/shared/openbotChannelCitations";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import {
  appendOpenBotMention,
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  insertOpenBotMention,
  serializeOpenBotMentionDraft,
  type OpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { type ComponentProps, useEffect, useEffectEvent, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import {
  ComposerEditor,
  type ComposerEditorHandle,
  type ComposerEditorSelection,
} from "../../components/ComposerEditor";
import {
  COMPOSER_BOTTOM_GUTTER,
  ComposerSurface,
  useComposerBottomInset,
  useComposerTextStyle,
} from "../../components/ComposerSurface";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { usePreventHeaderMinimization } from "../../components/ui/useBarInset";
import { cn } from "../../lib/cn";
import { assistantCitationDraftWithinLimit } from "../../lib/composerContext";
import {
  pickComposerFiles,
  pickComposerMedia,
  type ComposerMediaSource,
} from "../../lib/composerImages";
import { useServerConfigs } from "../../state/entities";
import { workspaceConnections } from "../../state/workspace";
import {
  appendComposerDraftAttachments,
  clearComposerDraft,
  composerDraftsAtom,
  getComposerDraftSnapshot,
  removeComposerDraftAttachment,
} from "../../state/use-composer-drafts";
import { serverEnvironment } from "../../state/server";
import { useComposerTextRole } from "../settings/appearance/useScaledTextRole";
import { ComposerAttachmentButton } from "../threads/ComposerAttachmentButton";
import { ComposerPopoverAnchor } from "../threads/ComposerPopoverAnchor";
import { useVoiceConversation, VoiceConversationBar } from "../voice-input/VoiceConversation";
import { appAtomRegistry } from "../../state/atom-registry";
import { syncOpenBotLiveActivity } from "../agent-awareness/openbotLiveActivity";
import { pendingOpenBotVoiceLaunchAtom } from "../shortcuts/openbotShortcutsRuntime";
import { readAloudController } from "../read-aloud/playback";
import {
  ComposerDictationButton,
  ComposerDictationError,
  ComposerDictationLevelPill,
} from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
import { MemberAvatar } from "./OpenBotAvatars";
import {
  discardOpenBotChannelMessage,
  enqueueOpenBotChannelMessage,
  retryOpenBotChannelMessage,
  startOpenBotChannelOutbox,
  useOpenBotChannelOutbox,
} from "./openbotChannelOutbox";

function runWithFinally(work: () => void, onFinally: () => void): void {
  try {
    work();
  } finally {
    onFinally();
  }
}

/** Draft key under the environment, so the composer upload worker sends its files there. */
const channelDraftKey = (environmentId: EnvironmentId, channelId: string) =>
  `${environmentId}:openbot-channel-${encodeURIComponent(channelId)}`;

/** Preserves unsent text, mentions, and inline citations across channel navigation. */
const channelBodyDrafts = new Map<string, OpenBotMentionDraft>();

interface MentionQueryMatch {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function findActiveMentionQuery(
  draft: OpenBotMentionDraft,
  cursor: number,
): MentionQueryMatch | null {
  const end = Math.max(0, Math.min(cursor, draft.text.length));
  let start = end - 1;
  while (start >= 0 && !/\s/u.test(draft.text[start]!) && draft.text[start] !== "@") {
    start -= 1;
  }
  if (start < 0 || draft.text[start] !== "@") return null;
  if (start > 0 && !/\s/u.test(draft.text[start - 1]!)) return null;
  if (
    draft.mentions.some(
      (mention) =>
        mention.start === start &&
        end <= mention.start + 1 + mention.name.length &&
        draft.text.slice(mention.start, mention.start + 1 + mention.name.length) ===
          `@${mention.name}`,
    )
  ) {
    return null;
  }
  return { start, end, query: draft.text.slice(start + 1, end) };
}

function MentionPopover(props: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly showEveryoneOption: boolean;
  readonly mentionMembers: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly title: string;
  }>;
  readonly selectedMentionIds: ReadonlySet<string>;
  readonly style?: ComponentProps<typeof Animated.View>["style"];
  readonly onPick: (agentId: string | null, label: string) => void;
}) {
  const gt = useGT();
  // UIKit can treat the results as the screen's main scroll view and resize the menu mid-swipe.
  usePreventHeaderMinimization();
  return (
    <Animated.View style={props.style}>
      <GlassSurface
        glassEffectStyle="clear"
        tintColorClassName="accent-glass-surface"
        style={{ flexShrink: 1, borderRadius: 16, overflow: "hidden" }}
      >
        <ScrollView
          className="max-h-[200px]"
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
        >
          {props.showEveryoneOption ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Mention everyone`}
              onPress={() => props.onPick(null, "everyone")}
              className="flex-row items-center gap-2.5 border-border px-3.5 py-2.5 active:opacity-60"
              style={{
                borderBottomWidth: props.mentionMembers.length > 0 ? StyleSheet.hairlineWidth : 0,
              }}
            >
              <View className="size-6 items-center justify-center rounded-full bg-subtle">
                <SymbolView
                  name="person.2"
                  size={13}
                  tintColorClassName="accent-foreground-muted"
                />
              </View>
              <View className="min-w-0 flex-1">
                <Text className="font-t3-medium text-sm text-foreground">@everyone</Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  <T>Notify all channel members</T>
                </Text>
              </View>
            </Pressable>
          ) : null}
          {props.mentionMembers.map((member, index) => {
            const selected = props.selectedMentionIds.has(member.id);
            const isLast = index === props.mentionMembers.length - 1;
            return (
              <Pressable
                key={member.id}
                accessibilityRole="button"
                accessibilityLabel={`@${member.name}`}
                onPress={() => props.onPick(member.id, member.name)}
                className="flex-row items-center gap-2.5 border-border px-3.5 py-2.5 active:opacity-60"
                style={{ borderBottomWidth: isLast ? 0 : StyleSheet.hairlineWidth }}
              >
                <MemberAvatar
                  environmentId={props.environmentId}
                  bots={props.bots}
                  id={member.id}
                  name={member.name}
                  size={24}
                />
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                    @{member.name}
                  </Text>
                  {member.title ? (
                    <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                      {member.title}
                    </Text>
                  ) : null}
                </View>
                {selected ? (
                  <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary" />
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </GlassSurface>
    </Animated.View>
  );
}

export interface OpenBotChannelPendingCitation {
  readonly citation: AssistantCitation;
  readonly markdown: string;
  readonly targetBot?: { readonly id: string; readonly name: string } | undefined;
  readonly nonce: number;
}

export function OpenBotChannelComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: Pick<OpenBotChannel, "id" | "name" | "members">;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly afterSequence: number;
  readonly replyTo: OpenBotChannelMessage | null;
  readonly pendingCitation?: OpenBotChannelPendingCitation | null;
  readonly bottomInset?: number;
  readonly mentionPopoverStyle?: ComponentProps<typeof Animated.View>["style"];
  readonly canStop?: boolean;
  readonly stopping?: boolean;
  readonly onStop?: () => void;
  readonly onCancelReply: () => void;
  readonly onJumpToMessage?: (messageId: string) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onSend: (text: string, attachments: ReadonlyArray<ChatAttachment>) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, channel } = props;
  const key = channelDraftKey(environmentId, channel.id);
  const defaultBottomInset = useComposerBottomInset();
  const bottomInset = props.bottomInset ?? defaultBottomInset;
  const bodyText = useComposerTextRole();
  const textStyle = useComposerTextStyle(bodyText);
  const editorRef = useRef<ComposerEditorHandle>(null);

  const [body, setBody] = useState<OpenBotMentionDraft>(
    () => channelBodyDrafts.get(key) ?? emptyOpenBotMentionDraft,
  );
  const bodyRef = useRef<OpenBotMentionDraft>(body);
  const [dictated, setDictated] = useState(false);
  const [sending, setSending] = useState(false);
  const [contentHeight, setContentHeight] = useState(0);
  const [selection, setSelection] = useState<ComposerEditorSelection>(() => ({
    start: body.text.length,
    end: body.text.length,
  }));
  const selectionRef = useRef<ComposerEditorSelection>(selection);
  const [manualMentionOpen, setManualMentionOpen] = useState(false);
  const attachments = useAtomValue(composerDraftsAtom)[key]?.attachments ?? [];
  const queuedMessages = useOpenBotChannelOutbox(environmentId, channel.id);
  const environments = useAtomValue(workspaceConnections.environmentsAtom);
  const environmentConnected = environments.some(
    (environment) =>
      environment.environmentId === environmentId && environment.connectionState === "connected",
  );
  const configs = useServerConfigs();
  const capabilities = configs.get(environmentId)?.environment.capabilities;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates persisted channel outbox and reconnect flush on mount
  useEffect(() => {
    void startOpenBotChannelOutbox();
  }, []);

  const minEditorHeight = Math.max(36, Math.ceil(bodyText.lineHeight + 8));
  const maxEditorHeight = Math.max(128, Math.ceil(bodyText.lineHeight * 5));
  const editorHeight = Math.max(
    minEditorHeight,
    Math.min(maxEditorHeight, body.text.length === 0 ? 0 : Math.ceil(contentHeight + 4)),
  );

  const update = (next: OpenBotMentionDraft) => {
    bodyRef.current = next;
    if (next.text.length > 0) channelBodyDrafts.set(key, next);
    else channelBodyDrafts.delete(key);
    setBody(next);
    if (next.text.length === 0) setDictated(false);
  };
  const setSelectionBoth = (next: ComposerEditorSelection) => {
    selectionRef.current = next;
    setSelection(next);
  };
  const handleChangeText = (text: string) => {
    update(editOpenBotMentionDraft(bodyRef.current, text));
  };

  const voice = useVoiceInputController({
    ownerKey: `openbot-channel:${environmentId}:${channel.id}`,
    label: `#${channel.name}`,
    selection,
    readDraftMessage: () => bodyRef.current.text,
    onChangeSelection: setSelectionBoth,
    onChangeDraftMessage: (text) => {
      update(editOpenBotMentionDraft(bodyRef.current, text));
      setDictated(text.length > 0);
    },
    disabled: sending,
  });
  const replySource = () => ({
    channel: serverEnvironment.openbotChannelLive({
      environmentId,
      input: { channelId: channel.id },
    }),
    afterSequence: props.afterSequence,
  });
  const enqueueSend = (text: string, sendAttachments: ReadonlyArray<ChatAttachment>) => {
    enqueueOpenBotChannelMessage({
      environmentId,
      channelId: channel.id,
      channelName: channel.name,
      text,
      recipientAgentId: leadingAddress(text).mentions[0]?.id ?? null,
      replyToMessageId: props.replyTo?.id ?? null,
      attachments: sendAttachments,
    });
    props.onCancelReply();
  };

  const conversation = useVoiceConversation(
    environmentId,
    `${environmentId}:openbot-channel:${channel.id}:`,
    async (text) => {
      if (environmentConnected && queuedMessages.length === 0) {
        return (await props.onSend(text, [])) ? replySource() : null;
      }
      enqueueSend(text, []);
      return null;
    },
  );
  const pendingVoiceLaunch = useAtomValue(pendingOpenBotVoiceLaunchAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fulfills pending Siri/Shortcut OpenBot voice launch for this channel
  useEffect(() => {
    if (
      !pendingVoiceLaunch ||
      pendingVoiceLaunch.environmentId !== environmentId ||
      pendingVoiceLaunch.channelId !== channel.id ||
      Date.now() - pendingVoiceLaunch.requestedAt > 15_000
    ) {
      return;
    }
    appAtomRegistry.set(pendingOpenBotVoiceLaunchAtom, null);
    if (conversation.available && !conversation.open) {
      void conversation.start();
    }
  }, [pendingVoiceLaunch, environmentId, channel.id, conversation]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs active OpenBot voice session to iOS Live Activity
  useEffect(() => {
    if (!conversation.open) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "voice",
        targetKind: "channel",
        targetId: channel.id,
        targetName: channel.name,
        statusText: m(msg("Voice ended")),
        phase: "completed",
      });
      return;
    }
    const statusText =
      conversation.state.phase === "starting"
        ? m(msg("Connecting voice…"))
        : conversation.state.phase === "speaking"
          ? m(msg("Speaking"))
          : m(msg("Listening"));
    void syncOpenBotLiveActivity({
      environmentId,
      kind: "voice",
      targetKind: "channel",
      targetId: channel.id,
      targetName: channel.name,
      statusText,
      phase: conversation.state.phase === "starting" ? "starting" : "running",
    });
  }, [conversation.open, conversation.state.phase, environmentId, channel.id, channel.name, m]);
  const presentation = resolveVoiceComposerPresentation(voice.state, m);
  const recording = voice.state.phase === "recording";
  const showsDictationLevel = recording || voice.state.phase === "transcribing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dictating again stops the reply being read, as OpenBot's microphone does
  useEffect(() => {
    if (recording) readAloudController.stop();
  }, [recording]);

  const { replyTo, pendingCitation } = props;
  const lastAutoMentionReplyIdRef = useRef<string | null>(null);
  const syncReplyAutoMention = useEffectEvent((reply: OpenBotChannelMessage | null) => {
    if (!reply) {
      lastAutoMentionReplyIdRef.current = null;
      return;
    }
    if (lastAutoMentionReplyIdRef.current === reply.id) return;
    lastAutoMentionReplyIdRef.current = reply.id;
    if (reply.author.kind !== "agent") return;
    const isMember = channel.members.some((member) => member.agentId === reply.author.id);
    if (!isMember) return;
    if (bodyRef.current.mentions.some((entry) => entry.id === reply.author.id)) return;
    const botName = props.bots.find((bot) => bot.id === reply.author.id)?.name ?? reply.author.name;
    const next = appendOpenBotMention(bodyRef.current, { id: reply.author.id, name: botName });
    if (next !== bodyRef.current) {
      update(next);
      const nextSelection = { start: next.text.length, end: next.text.length };
      setSelectionBoth(nextSelection);
      requestAnimationFrame(() => editorRef.current?.setSelection(nextSelection));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-inserts @Bot mention when starting a reply to a bot message
  useEffect(() => {
    syncReplyAutoMention(replyTo);
  }, [replyTo]);

  const lastCitationNonceRef = useRef<number>(0);
  const insertPendingCitation = useEffectEvent(
    (pending: OpenBotChannelPendingCitation | null | undefined) => {
      if (!pending || pending.nonce === lastCitationNonceRef.current) return;
      lastCitationNonceRef.current = pending.nonce;
      let current = bodyRef.current;
      let caretStart = Math.max(0, Math.min(selectionRef.current.start, current.text.length));
      let caretEnd = Math.max(caretStart, Math.min(selectionRef.current.end, current.text.length));
      if (
        pending.targetBot &&
        current.mentions.length === 0 &&
        !/(?:^|\s)@everyone(?:\s|$)/u.test(current.text)
      ) {
        const beforeLength = current.text.length;
        const withMention = insertOpenBotMention(current, pending.targetBot, 0, 0);
        const delta = withMention.text.length - beforeLength;
        current = withMention;
        caretStart += delta;
        caretEnd += delta;
      }
      const needsLeadingSpace = caretStart > 0 && !/\s/u.test(current.text[caretStart - 1]!);
      const prefix = needsLeadingSpace ? " " : "";
      const hasTrailingSpace = current.text[caretEnd] === " ";
      const suffix = hasTrailingSpace ? "" : " ";
      const inserted = `${prefix}${pending.markdown}${suffix}`;
      const nextText = current.text.slice(0, caretStart) + inserted + current.text.slice(caretEnd);
      const nextDraft = editOpenBotMentionDraft(current, nextText);
      const serializedLength = serializeChannelCitations(
        serializeOpenBotMentionDraft(nextDraft),
      ).length;
      if (
        !assistantCitationDraftWithinLimit(nextText) ||
        serializedLength > OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH
      ) {
        Dialog.alert(
          gt`Could not add quote`,
          gt`This quote would make the message too long to send. Shorten the draft or select less text.`,
        );
        return;
      }
      const nextCursor = caretStart + inserted.length + (hasTrailingSpace ? 1 : 0);
      update(nextDraft);
      const nextSelection = { start: nextCursor, end: nextCursor };
      setSelectionBoth(nextSelection);
      requestAnimationFrame(() => {
        editorRef.current?.focus();
        editorRef.current?.setSelection(nextSelection);
      });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inserts a quoted passage from the channel timeline inline into the composer draft
  useEffect(() => {
    insertPendingCitation(pendingCitation);
  }, [pendingCitation]);

  const activeMention =
    channel.members.length > 0 ? findActiveMentionQuery(body, selection.end) : null;
  const showMentionPopover =
    channel.members.length > 0 && (activeMention !== null || manualMentionOpen);
  const mentionFilter = activeMention ? activeMention.query.trim().toLowerCase() : "";
  const mentionMembers = channel.members
    .map((member) => {
      const bot = props.bots.find((candidate) => candidate.id === member.agentId);
      const name = bot?.name ?? member.agentId;
      return { id: member.agentId, name, title: bot?.title ?? "" };
    })
    .filter(
      (member) =>
        mentionFilter.length === 0 ||
        member.name.toLowerCase().includes(mentionFilter) ||
        member.title.toLowerCase().includes(mentionFilter),
    );
  const showEveryoneOption =
    channel.members.length > 1 &&
    (mentionFilter.length === 0 || "everyone".includes(mentionFilter));
  const hasMentionMatches = showEveryoneOption || mentionMembers.length > 0;
  const selectedMentionIds = new Set(body.mentions.map(({ id }) => id));

  const pickMention = (agentId: string | null, label: string) => {
    const target = agentId == null ? null : { id: agentId, name: label };
    if (activeMention) {
      const next = insertOpenBotMention(
        bodyRef.current,
        target,
        activeMention.start,
        activeMention.end,
      );
      const inserted = target ? `@${target.name} ` : "@everyone ";
      const nextCursor = activeMention.start + inserted.length;
      update(next);
      const nextSelection = { start: nextCursor, end: nextCursor };
      setSelectionBoth(nextSelection);
      setManualMentionOpen(false);
      requestAnimationFrame(() => {
        editorRef.current?.focus();
        editorRef.current?.setSelection(nextSelection);
      });
      return;
    }
    const next = appendOpenBotMention(bodyRef.current, target);
    if (next !== bodyRef.current) {
      update(next);
      const nextSelection = { start: next.text.length, end: next.text.length };
      setSelectionBoth(nextSelection);
      requestAnimationFrame(() => {
        editorRef.current?.focus();
        editorRef.current?.setSelection(nextSelection);
      });
    }
    setManualMentionOpen(false);
  };

  const pick = async (kind: ComposerMediaSource | "files") => {
    const existingCount = getComposerDraftSnapshot(key).attachments.length;
    const picked = await settlePromise(async () => {
      const result =
        kind === "files"
          ? await pickComposerFiles({
              existingCount,
              maxBytes: capabilities?.fileAttachments?.maxUploadBytes,
            })
          : await pickComposerMedia({
              existingCount,
              source: kind,
              maxVideoBytes: capabilities?.fileAttachments?.maxUploadBytes,
            });
      const files = "files" in result ? result.files : result.attachments;
      const rejected = appendComposerDraftAttachments(key, files);
      if (result.error || rejected > 0)
        Dialog.alert(gt`Could not attach file`, result.error ?? gt`Too many attachments.`);
    });
    if (AsyncResult.isFailure(picked)) {
      const error = squashAtomCommandFailure(picked);
      Dialog.alert(gt`Could not attach file`, errorDisplayMessage(error, m) ?? gt`Try again.`);
    }
  };

  const serialized = serializeChannelCitations(serializeOpenBotMentionDraft(body)).trim();
  const uploading = attachments.some(
    (attachment) =>
      !attachment.uploadedAttachmentId || attachment.uploadEnvironmentId !== environmentId,
  );
  const hasPayload = serialized.length > 0 || attachments.length > 0;
  const canSend = hasPayload && !sending && !voice.blocksSubmission;
  const showsStop = Boolean(props.canStop && props.onStop && !hasPayload && !sending);

  const send = async () => {
    if (!canSend) return;
    if (uploading) {
      Dialog.alert(
        gt`Attachments are not ready`,
        gt`Wait for uploads to finish, or retry failed uploads.`,
      );
      return;
    }
    await editorRef.current?.flushPendingInput();
    const fullText = serializeChannelCitations(
      serializeOpenBotMentionDraft(bodyRef.current),
    ).trim();
    if (fullText.length === 0 && attachments.length === 0) return;
    setSending(true);
    runWithFinally(
      () => {
        enqueueSend(
          fullText,
          attachments.map((attachment) => ({
            type: attachment.type,
            id: ChatAttachmentId.make(attachment.uploadedAttachmentId!),
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
          })),
        );
      },
      () => setSending(false),
    );
    conversation.call.dictated(
      dictated && environmentConnected ? replySource() : null,
      conversation.scope,
    );
    update(emptyOpenBotMentionDraft);
    setSelectionBoth({ start: 0, end: 0 });
    setContentHeight(0);
    setManualMentionOpen(false);
    clearComposerDraft(key);
  };

  if (conversation.open) {
    return (
      <View style={{ paddingBottom: bottomInset }}>
        <VoiceConversationBar {...conversation} />
      </View>
    );
  }

  const showsMention = showMentionPopover && hasMentionMatches;
  const showsDictationError = voice.state.phase === "error" && !showsMention;
  const showsPopover = showsMention || showsDictationLevel || showsDictationError;

  return (
    <View
      className={Platform.OS === "android" ? "bg-screen px-3" : "px-3"}
      style={{ paddingTop: 6, paddingBottom: bottomInset + COMPOSER_BOTTOM_GUTTER }}
    >
      <View
        className={
          Platform.OS === "android"
            ? "hidden"
            : "absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
        }
        pointerEvents="none"
      />
      <View className="relative gap-2">
        {showsPopover ? (
          <ComposerPopoverAnchor
            passthrough={
              !showsMention && (!showsDictationError || voice.state.errorCode === "no-speech")
            }
          >
            <View className="gap-2">
              {showsMention ? (
                <MentionPopover
                  environmentId={environmentId}
                  bots={props.bots}
                  showEveryoneOption={showEveryoneOption}
                  mentionMembers={mentionMembers}
                  selectedMentionIds={selectedMentionIds}
                  style={props.mentionPopoverStyle}
                  onPick={pickMention}
                />
              ) : null}
              {showsDictationLevel ? (
                <ComposerDictationLevelPill audioLevels={voice.audioLevels} />
              ) : null}
              {showsDictationError ? (
                <ComposerDictationError
                  error={voice.state.error}
                  code={voice.state.errorCode}
                  onDismiss={voice.cancel}
                />
              ) : null}
            </View>
          </ComposerPopoverAnchor>
        ) : null}

        {queuedMessages.length > 0 ? (
          <View className="gap-1.5">
            {queuedMessages.map((item) => {
              const failed = item.state === "failed";
              const itemSending = item.state === "sending";
              const previewText = openBotQuoteText(channelMessageCopyText(item.text)).trim();
              const attachmentCount = item.attachments.length;
              const statusText = itemSending
                ? gt`Sending…`
                : failed
                  ? (item.error ?? gt`Could not send the message.`)
                  : environmentConnected
                    ? gt`Queued · retrying…`
                    : gt`Queued · waiting to reconnect`;
              return (
                <View
                  key={item.clientMessageId}
                  className={cn(
                    "gap-1.5 rounded-xl border bg-sheet/95 px-3 py-2",
                    failed ? "border-danger/60" : "border-border-subtle",
                  )}
                >
                  <View className="flex-row items-center gap-2">
                    {itemSending ? (
                      <AppActivityIndicator size="small" />
                    ) : (
                      <SymbolView
                        name={failed ? "exclamationmark.triangle" : "clock"}
                        size={13}
                        tintColorClassName={failed ? "accent-danger" : "accent-foreground-muted"}
                      />
                    )}
                    <View className="min-w-0 flex-1">
                      <Text className="text-xs text-foreground" numberOfLines={2}>
                        {previewText.length > 0
                          ? previewText
                          : attachmentCount === 1
                            ? gt`1 attachment`
                            : gt`${{ count: attachmentCount }} attachments`}
                      </Text>
                      <Text
                        className={cn(
                          "text-[11px]",
                          failed ? "text-danger" : "text-foreground-muted",
                        )}
                        numberOfLines={2}
                      >
                        {statusText}
                      </Text>
                    </View>
                  </View>
                  {itemSending ? null : (
                    <View className="flex-row items-center gap-3 pl-5">
                      {failed || environmentConnected ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => retryOpenBotChannelMessage(item.clientMessageId)}
                          hitSlop={6}
                          className="active:opacity-70"
                        >
                          <Text className="font-t3-medium text-xs text-primary-text">
                            <T>Retry</T>
                          </Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => discardOpenBotChannelMessage(item.clientMessageId)}
                        hitSlop={6}
                        className="active:opacity-70"
                      >
                        <Text className="font-t3-medium text-xs text-foreground-muted">
                          <T>Discard</T>
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        ) : null}

        {props.replyTo ? (
          <View className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-sheet/95 px-3 py-1.5">
            <Pressable
              accessibilityRole="button"
              className="min-w-0 flex-1 active:opacity-70"
              onPress={() => {
                if (props.replyTo) props.onJumpToMessage?.(props.replyTo.id);
              }}
            >
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                <T>
                  Replying to <Var>{props.replyTo.author.name}</Var>:{" "}
                  <Var>{openBotQuoteText(channelMessageCopyText(props.replyTo.message.text))}</Var>
                </T>
              </Text>
            </Pressable>
            <Pressable onPress={props.onCancelReply} hitSlop={6}>
              <Text className="font-t3-medium text-xs text-primary-text">
                <T>Cancel</T>
              </Text>
            </Pressable>
          </View>
        ) : null}

        {attachments.length > 0 ? (
          <ComposerAttachmentStrip
            environmentId={environmentId}
            attachments={attachments}
            onRemove={(id) => {
              if (!sending) removeComposerDraftAttachment(key, id);
            }}
            onPressPreview={props.onPressPreview}
          />
        ) : null}

        <ComposerSurface
          animateLayout={false}
          style={{
            borderRadius: 24,
            borderCurve: "circular",
            overflow: "hidden",
            paddingTop: 8,
            paddingBottom: 4,
            paddingHorizontal: 8,
          }}
        >
          <View className="px-2">
            <ComposerEditor
              ref={editorRef}
              inlineChips="citations-only"
              environmentId={environmentId}
              onGoToMessage={(citation) => props.onJumpToMessage?.(citation.messageId)}
              multiline
              value={body.text}
              selection={selection}
              readOnly={voice.freezesEditor || sending}
              dictationEdit={voice.dictationEdit}
              onChangeText={handleChangeText}
              onSelectionChange={setSelectionBoth}
              placeholder={gt`Message #${{ name: channel.name }}`}
              singleLineCentered={false}
              contentInsetVertical={0}
              scrollEnabled={Platform.OS === "android" || contentHeight >= maxEditorHeight}
              onContentSizeChange={({ height }) => setContentHeight(height)}
              style={{ height: editorHeight }}
              textStyle={textStyle}
              onSubmit={() => void send()}
              submitTitle={gt`Send`}
            />
          </View>
          <View className="flex-row items-center justify-between pt-0.5">
            <View className="flex-row items-center">
              {capabilities !== undefined ? (
                <ComposerAttachmentButton
                  disabled={sending}
                  supportsFiles
                  onPickMedia={pick}
                  onPickFiles={() => pick("files")}
                />
              ) : null}
              {channel.members.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Mention a member`}
                  accessibilityState={{ expanded: showMentionPopover }}
                  disabled={sending}
                  onPress={() => setManualMentionOpen((open) => !open)}
                  className="size-[44px] shrink-0 items-center justify-center active:opacity-70"
                >
                  <View
                    className={cn(
                      "size-8 items-center justify-center rounded-full",
                      showMentionPopover ? "bg-primary/15" : "bg-transparent",
                    )}
                  >
                    <Text
                      className={cn(
                        "font-t3-semibold text-base leading-none",
                        showMentionPopover ? "text-primary-text" : "text-foreground-muted",
                      )}
                    >
                      @
                    </Text>
                  </View>
                </Pressable>
              ) : null}
            </View>
            <View className="flex-row items-center">
              {conversation.available && voice.isAvailable && !canSend && !sending && !showsStop ? (
                <ComposerActionButton
                  accessibilityLabel={gt`Voice conversation`}
                  icon="headphones"
                  onPress={conversation.call.start}
                />
              ) : null}
              <ComposerDictationButton
                state={voice.state}
                statusLabel={presentation.statusLabel}
                isAvailable={voice.isAvailable}
                disabled={sending}
                onStart={voice.start}
                onStop={voice.stop}
                onCancel={voice.cancel}
              />
              {sending || props.stopping ? (
                <View className="size-[44px] shrink-0 items-center justify-center">
                  <AppActivityIndicator size="small" />
                </View>
              ) : showsStop ? (
                <ComposerActionButton
                  accessibilityLabel={gt`Stop`}
                  icon="stop.fill"
                  variant="danger"
                  onPress={() => props.onStop?.()}
                />
              ) : (
                <ComposerActionButton
                  accessibilityLabel={gt`Send`}
                  icon="arrow.up"
                  disabled={!canSend}
                  onPress={() => void send()}
                />
              )}
            </View>
          </View>
        </ComposerSurface>
      </View>
    </View>
  );
}
