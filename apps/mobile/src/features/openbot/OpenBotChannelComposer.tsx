import { useAtomValue } from "@effect/atom-react";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type {
  ChatAttachment,
  EnvironmentId,
  OpenBotBot,
  OpenBotChannel,
  OpenBotChannelMessage,
} from "@t3tools/contracts";
import { ChatAttachmentId } from "@t3tools/contracts";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import {
  appendOpenBotMention,
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  insertOpenBotMention,
  serializeOpenBotMentionDraft,
  type OpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";

import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { cn } from "../../lib/cn";
import {
  pickComposerFiles,
  pickComposerMedia,
  type ComposerMediaSource,
} from "../../lib/composerImages";
import { useServerConfigs } from "../../state/entities";
import {
  appendComposerDraftAttachments,
  clearComposerDraft,
  composerDraftsAtom,
  getComposerDraftSnapshot,
  removeComposerDraftAttachment,
} from "../../state/use-composer-drafts";
import { serverEnvironment } from "../../state/server";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { useVoiceConversation, VoiceConversationBar } from "../voice-input/VoiceConversation";
import { readAloudController } from "../read-aloud/playback";
import { ComposerAttachmentButton } from "../threads/ComposerAttachmentButton";
import {
  ComposerDictationButton,
  ComposerDictationError,
  ComposerDictationLevelPill,
} from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
import { MemberAvatar } from "./OpenBotAvatars";

/** Draft key under the environment, so the composer upload worker sends its files there. */
const channelDraftKey = (environmentId: EnvironmentId, channelId: string) =>
  `${environmentId}:openbot-channel-${encodeURIComponent(channelId)}`;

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

export function OpenBotChannelComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: Pick<OpenBotChannel, "id" | "name" | "members">;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly afterSequence: number;
  readonly replyTo: OpenBotChannelMessage | null;
  readonly pendingCitation?: { readonly snippet: string; readonly nonce: number } | null;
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
  const [body, setBody] = useState(emptyOpenBotMentionDraft);
  const bodyRef = useRef<OpenBotMentionDraft>(emptyOpenBotMentionDraft);
  const [dictated, setDictated] = useState(false);
  const [sending, setSending] = useState(false);
  const [selection, setSelection] = useState<ComposerEditorSelection>({ start: 0, end: 0 });
  const [manualMentionOpen, setManualMentionOpen] = useState(false);
  const attachments = useAtomValue(composerDraftsAtom)[key]?.attachments ?? [];
  const configs = useServerConfigs();
  const capabilities = configs.get(environmentId)?.environment.capabilities;
  const update = (next: OpenBotMentionDraft) => {
    bodyRef.current = next;
    setBody(next);
    if (next.text.length === 0) setDictated(false);
  };
  const setText = (text: string) => {
    const prevLength = bodyRef.current.text.length;
    update(editOpenBotMentionDraft(bodyRef.current, text));
    setSelection((current) => {
      const nextPos = Math.max(0, Math.min(text.length, current.end + (text.length - prevLength)));
      return { start: nextPos, end: nextPos };
    });
  };

  const voice = useVoiceInputController({
    ownerKey: `openbot-channel:${environmentId}:${channel.id}`,
    label: `#${channel.name}`,
    selection,
    readDraftMessage: () => bodyRef.current.text,
    onChangeSelection: setSelection,
    onChangeDraftMessage: (text) => {
      setText(text);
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
  const conversation = useVoiceConversation(
    environmentId,
    `${environmentId}:openbot-channel:${channel.id}:`,
    async (text) => ((await props.onSend(text, [])) ? replySource() : null),
  );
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
      setSelection({ start: next.text.length, end: next.text.length });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-inserts @Bot mention when starting a reply to a bot message
  useEffect(() => {
    syncReplyAutoMention(replyTo);
  }, [replyTo]);

  const lastCitationNonceRef = useRef<number>(0);
  const insertPendingCitation = useEffectEvent(
    (citation: { readonly snippet: string; readonly nonce: number } | null | undefined) => {
      if (!citation || citation.nonce === lastCitationNonceRef.current) return;
      lastCitationNonceRef.current = citation.nonce;
      const current = bodyRef.current;
      const prefix = current.text.length === 0 || /\s$/.test(current.text) ? "" : " ";
      const next = editOpenBotMentionDraft(current, `${current.text}${prefix}${citation.snippet} `);
      update(next);
      setSelection({ start: next.text.length, end: next.text.length });
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inserts a quoted passage from the channel timeline into the composer draft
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
      setSelection({ start: nextCursor, end: nextCursor });
      setManualMentionOpen(false);
      return;
    }
    const next = appendOpenBotMention(bodyRef.current, target);
    if (next !== bodyRef.current) {
      update(next);
      setSelection({ start: next.text.length, end: next.text.length });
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

  const text = serializeOpenBotMentionDraft(body).trim();
  const uploading = attachments.some(
    (attachment) =>
      !attachment.uploadedAttachmentId || attachment.uploadEnvironmentId !== environmentId,
  );
  const canSend =
    (text.length > 0 || attachments.length > 0) && !sending && !voice.blocksSubmission;
  const showsStop = Boolean(
    props.canStop && props.onStop && text.length === 0 && attachments.length === 0 && !sending,
  );

  const send = async () => {
    if (!canSend) return;
    if (uploading) {
      Dialog.alert(
        gt`Attachments are not ready`,
        gt`Wait for uploads to finish, or retry failed uploads.`,
      );
      return;
    }
    setSending(true);
    const sent = await props
      .onSend(
        text,
        attachments.map((attachment) => ({
          type: attachment.type,
          id: ChatAttachmentId.make(attachment.uploadedAttachmentId!),
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
        })),
      )
      .finally(() => setSending(false));
    if (!sent) return;
    conversation.call.dictated(dictated ? replySource() : null, conversation.scope);
    update(emptyOpenBotMentionDraft);
    clearComposerDraft(key);
  };

  if (conversation.open) return <VoiceConversationBar {...conversation} />;
  return (
    <View className="gap-2 border-t border-border-subtle bg-sheet px-4 py-3">
      {props.replyTo ? (
        <View className="flex-row items-center justify-between gap-2 rounded-lg bg-subtle px-3 py-1.5">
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
                <Var>{openBotQuoteText(props.replyTo.message.text)}</Var>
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
      {showMentionPopover && hasMentionMatches ? (
        <View className="overflow-hidden rounded-xl border border-border-subtle bg-screen">
          <ScrollView
            keyboardShouldPersistTaps="always"
            nestedScrollEnabled
            style={{ maxHeight: 192 }}
          >
            {showEveryoneOption ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Mention everyone`}
                onPress={() => pickMention(null, "everyone")}
                className="flex-row items-center gap-2.5 border-b border-border-subtle px-3 py-2 active:bg-subtle"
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
            {mentionMembers.map((member, index) => {
              const selected = body.mentions.some(({ id }) => id === member.id);
              const isLast = index === mentionMembers.length - 1;
              return (
                <Pressable
                  key={member.id}
                  accessibilityRole="button"
                  accessibilityLabel={`@${member.name}`}
                  onPress={() => pickMention(member.id, member.name)}
                  className={cn(
                    "flex-row items-center gap-2.5 px-3 py-2 active:bg-subtle",
                    !isLast && "border-b border-border-subtle",
                  )}
                >
                  <MemberAvatar
                    environmentId={environmentId}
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
      {showsDictationLevel ? <ComposerDictationLevelPill audioLevels={voice.audioLevels} /> : null}
      <ComposerDictationError
        error={voice.state.phase === "error" ? voice.state.error : null}
        code={voice.state.phase === "error" ? voice.state.errorCode : undefined}
        onDismiss={voice.cancel}
      />
      <View className="flex-row items-end gap-1">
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
            className={cn(
              "size-10 items-center justify-center rounded-full active:opacity-70",
              showMentionPopover ? "bg-primary/15" : "bg-transparent",
            )}
          >
            <Text
              className={cn(
                "font-t3-semibold text-base",
                showMentionPopover ? "text-primary-text" : "text-foreground-muted",
              )}
            >
              @
            </Text>
          </Pressable>
        ) : null}
        <TextInput
          value={body.text}
          onChangeText={setText}
          selection={selection}
          onSelectionChange={({ nativeEvent }) => setSelection(nativeEvent.selection)}
          readOnly={voice.freezesEditor}
          placeholder={gt`Message #${{ name: channel.name }}`}
          placeholderTextColorClassName="accent-foreground-muted"
          multiline
          className="max-h-28 min-h-10 flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
        />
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
        {showsStop ? (
          <Button
            size="compact"
            tone="contrast"
            icon="stop.fill"
            label={gt`Stop`}
            disabled={props.stopping}
            loading={props.stopping}
            onPress={() => props.onStop?.()}
          />
        ) : (
          <Button
            size="compact"
            tone="primary"
            icon="arrow.up"
            label={gt`Send`}
            disabled={!canSend}
            loading={sending}
            onPress={() => void send()}
          />
        )}
      </View>
    </View>
  );
}
