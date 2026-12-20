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
  serializeOpenBotMentionDraft,
  type OpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import type { ComposerEditorSelection } from "../../components/ComposerEditor";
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

/** Draft key under the environment, so the composer upload worker sends its files there. */
const channelDraftKey = (environmentId: EnvironmentId, channelId: string) =>
  `${environmentId}:openbot-channel-${encodeURIComponent(channelId)}`;

export function OpenBotChannelComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: Pick<OpenBotChannel, "id" | "name" | "members">;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly afterSequence: number;
  readonly replyTo: OpenBotChannelMessage | null;
  readonly pendingCitation?: { readonly snippet: string; readonly nonce: number } | null;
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
  const bodyRef = useRef<OpenBotMentionDraft>(body);
  const [dictated, setDictated] = useState(false);
  const [sending, setSending] = useState(false);
  const [selection, setSelection] = useState<ComposerEditorSelection>({ start: 0, end: 0 });
  const attachments = useAtomValue(composerDraftsAtom)[key]?.attachments ?? [];
  const configs = useServerConfigs();
  const capabilities = configs.get(environmentId)?.environment.capabilities;
  const update = (next: OpenBotMentionDraft) => {
    bodyRef.current = next;
    setBody(next);
    if (next.text.length === 0) setDictated(false);
  };
  const setText = (text: string) => update(editOpenBotMentionDraft(bodyRef.current, text));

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

  const lastAutoMentionReplyIdRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-inserts @Bot mention when starting a reply to a bot message
  useEffect(() => {
    const reply = props.replyTo;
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
      bodyRef.current = next;
      setBody(next);
    }
  }, [props.replyTo, channel.members, props.bots]);

  const lastCitationNonceRef = useRef<number>(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inserts a quoted passage from the channel timeline into the composer draft
  useEffect(() => {
    const citation = props.pendingCitation;
    if (!citation || citation.nonce === lastCitationNonceRef.current) return;
    lastCitationNonceRef.current = citation.nonce;
    const current = bodyRef.current.text;
    const prefix = current.length === 0 || /\s$/.test(current) ? "" : " ";
    const next = editOpenBotMentionDraft(
      bodyRef.current,
      `${current}${prefix}${citation.snippet} `,
    );
    bodyRef.current = next;
    setBody(next);
  }, [props.pendingCitation]);

  const mention = (agentId: string | null, label: string) => {
    const next = appendOpenBotMention(
      bodyRef.current,
      agentId == null ? null : { id: agentId, name: label },
    );
    if (next !== bodyRef.current) update(next);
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
      {channel.members.length > 0 ? (
        <View className="flex-row flex-wrap gap-1.5">
          {channel.members.length > 1 ? (
            <Pressable
              onPress={() => mention(null, "everyone")}
              className="rounded-full bg-subtle px-2.5 py-1"
            >
              <Text className="text-xs text-foreground-muted">@everyone</Text>
            </Pressable>
          ) : null}
          {channel.members.map((member) => {
            const name =
              props.bots.find((bot) => bot.id === member.agentId)?.name ?? member.agentId;
            const selected = body.mentions.some(({ id }) => id == member.agentId);
            return (
              <Pressable
                key={member.agentId}
                onPress={() => mention(member.agentId, name)}
                className={cn("rounded-full px-2.5 py-1", selected ? "bg-primary/20" : "bg-subtle")}
              >
                <Text
                  className={cn(
                    "text-xs",
                    selected ? "font-t3-medium text-primary-text" : "text-foreground-muted",
                  )}
                >
                  @{name}
                </Text>
              </Pressable>
            );
          })}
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
        {conversation.available && voice.isAvailable && !canSend && !sending ? (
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
        <Button
          size="compact"
          tone="primary"
          icon="arrow.up"
          label={gt`Send`}
          disabled={!canSend}
          loading={sending}
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}
