import { useAtomValue } from "@effect/atom-react";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import { isPasteAsTextShortcut } from "@t3tools/client-runtime/text-paste";
import {
  fileAttachmentTooLargeMessage,
  formatAttachmentSize,
} from "@t3tools/client-runtime/state/attachments";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { OpenBotBot, OpenBotSkills } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  type OpenBotChannelMessage,
  openBotChannelWorkerIds,
} from "@t3tools/contracts/openbotChannels";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import {
  appendOpenBotMention,
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  insertOpenBotMention,
  serializeOpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpIcon,
  AtSignIcon,
  CircleAlertIcon,
  ImageIcon,
  PaperclipIcon,
  PlayIcon,
  PuzzleIcon,
  RouteIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import {
  type ComposerListEdit,
  listContinuationForEnter,
  listIndentForTab,
  listOutdentForTab,
} from "@t3tools/client-runtime/composer-editor/list-continuation";
import { useAttachmentUploadProgress } from "../../hooks/useAttachmentUploadProgress";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useTheme } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachment,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import {
  attachmentUploadFailureText,
  type AttachmentUploadState,
} from "../../lib/attachmentUploadState";
import { isHeicImageFile, prepareImageForAttachment } from "../../lib/imageCompression";
import { cn, isMacPlatform } from "../../lib/utils";
import { prepareVideoFirstFrame } from "../../lib/videoFirstFrame";
import { readAloudController } from "../../speech/readAloud";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { textDirection } from "../../textDirection";
import { isVideoAttachment } from "../../types";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import type { PastedComposerClipboard } from "../composerInlineTokenPaste";
import {
  type ComposerPromptEditorHandle,
  ComposerPromptEditorTiptap as ComposerPromptEditor,
} from "../ComposerPromptEditorTiptap";
import { ComposerFilePreviewDialog } from "../chat/ComposerAttachmentStrip";
import { ComposerBanner } from "../chat/ComposerBanner";
import { ComposerImageThumbnail } from "../chat/ComposerImageThumbnail";
import { ComposerDictationLevelPill, ComposerSpeechControls } from "../chat/ComposerSpeechButton";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import {
  attachVideoThumbnail,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../chat/ExpandedImagePreview";
import type { EditedImage } from "../chat/ImageAnnotationOverlay";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { ReadAloudBar } from "../chat/ReadAloudBar";
import { VoiceInputSetup } from "../chat/VoiceInputSetup";
import {
  classifyComposerAttachmentFile,
  clipboardHtmlImageContent,
  clipboardImageNotReady,
  imagesToAttachBesidePastedText,
  shouldHandleComposerAttachmentPaste,
} from "../chat/composerAttachmentFiles";
import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { AttachmentImage } from "../media/AttachmentImage";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { MemberAvatar } from "./ChannelAvatar";
import { serializeChannelCitations } from "./channelCitations";
import { ChannelQuote } from "./ChannelQuote";
import {
  leadingAutoMentionReplaceEnd,
  readChannelDraft,
  stageAttachment,
  type StagedAttachment,
  updateChannelDraft,
  useChannelDraft,
} from "./channelDraftStore";

const EMPTY_OPENBOT_SKILLS_ATOM = Atom.make<AsyncResult.AsyncResult<OpenBotSkills, unknown>>(
  AsyncResult.initial(),
);

/** The `@name` being typed right before the caret, if any. */
function typedMention(text: string, caret: number) {
  const match = /(?:^|\s)@([^\s@]{0,40})$/u.exec(text.slice(0, caret));
  return match ? { query: match[1]!, start: caret - match[1]!.length - 1 } : null;
}

/** The `/skill` or `/name` token being typed right before the caret, if any. */
function typedSlashSkill(text: string, caret: number) {
  const match = /(?:^|\s)\/(?:skill:)?([^\s/]{0,60})$/u.exec(text.slice(0, caret));
  if (!match) return null;
  const full = match[0]!;
  const slashOffset = full.indexOf("/");
  const start = caret - (full.length - slashOffset);
  return { query: match[1]!, start };
}

function collectLiveChannelSkills(
  botSkills: OpenBotSkills | null,
  serverConfig: {
    readonly providers: ReadonlyArray<{ readonly skills: ReadonlyArray<ServerProviderSkill> }>;
  } | null,
): ReadonlyArray<ServerProviderSkill> {
  const byName = new Map<string, ServerProviderSkill>();
  if (botSkills) {
    for (const skill of botSkills.skills) {
      if (skill.installed && !skill.installed.enabled) continue;
      const name = skill.name.trim();
      if (!name) continue;
      byName.set(name.toLowerCase(), {
        name,
        displayName: name,
        ...(skill.description.trim() ? { description: skill.description.trim() } : {}),
        path: skill.id,
        enabled: true,
      });
    }
  }
  if (serverConfig) {
    for (const provider of serverConfig.providers) {
      for (const skill of provider.skills) {
        if (!skill.enabled || skill.userInvocable === false) continue;
        const key = skill.name.toLowerCase();
        if (!byName.has(key)) {
          byName.set(key, skill);
        }
      }
    }
  }
  return [...byName.values()];
}

const EVERYONE = "everyone";

/** Validates, optionally compresses, stages, and uploads files into a channel draft. */
export async function stageAndUploadChannelFiles(input: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly picked: ReadonlyArray<File>;
  readonly limitReachedTitle: string;
  readonly messages: M;
}): Promise<void> {
  const { environmentId, draftKey, picked, limitReachedTitle, messages } = input;
  if (picked.length === 0) return;
  const currentCount = readChannelDraft(draftKey).files.length;
  const remainingSlots = Math.max(0, PROVIDER_SEND_TURN_MAX_ATTACHMENTS - currentCount);
  if (remainingSlots === 0) {
    toastManager.add({ type: "error", title: limitReachedTitle });
    return;
  }
  const candidates = picked.slice(0, remainingSlots);
  if (picked.length > remainingSlots) {
    toastManager.add({ type: "error", title: limitReachedTitle });
  }
  const shouldResize = readResizeImageAttachments();
  const added: StagedAttachment[] = [];
  for (const rawFile of candidates) {
    const kind = classifyComposerAttachmentFile(rawFile);
    let fileToStage = rawFile;
    if (kind === "image") {
      if (
        shouldResize ||
        isHeicImageFile(rawFile) ||
        rawFile.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      ) {
        const prepared = await prepareImageForAttachment(
          rawFile,
          PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
          { resize: shouldResize },
        );
        if (prepared.ok) {
          fileToStage = prepared.file;
        } else if (rawFile.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
          toastManager.add({
            type: "error",
            title: fileAttachmentTooLargeMessage(
              rawFile.name,
              PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
              messages,
            ),
          });
          continue;
        }
      }
    } else if (rawFile.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      toastManager.add({
        type: "error",
        title: fileAttachmentTooLargeMessage(
          rawFile.name,
          PROVIDER_SEND_TURN_MAX_FILE_BYTES,
          messages,
        ),
      });
      continue;
    }
    const stagedItem = stageAttachment(fileToStage);
    startAttachmentUpload({ environmentId, image: stagedItem });
    added.push(stagedItem);
  }
  if (added.length > 0) {
    updateChannelDraft(draftKey, (current) => ({ files: [...current.files, ...added] }));
  }
}

/** Extracts `channelId` from `ChannelPage`'s `JSON.stringify([environmentId, channelId])` draft key. */
function channelIdFromDraftKey(draftKey: string, environmentId: EnvironmentId): string | null {
  try {
    const parsed: unknown = JSON.parse(draftKey);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      parsed[0] === environmentId &&
      typeof parsed[1] === "string" &&
      parsed[1].length > 0
    ) {
      return parsed[1];
    }
    return null;
  } catch {
    return null;
  }
}

export function ChannelComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly inputRef: React.RefObject<ComposerPromptEditorHandle | null>;
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly lead: OpenBotBot | undefined;
  readonly directTo?: string;
  readonly decisionRoutingEnabled?: boolean | undefined;
  readonly workingCount?: number | undefined;
  readonly suppressDragDrop?: boolean | undefined;
  readonly reply: OpenBotChannelMessage | null;
  readonly onSend: (
    text: string,
    attachments: ReadonlyArray<ChatAttachment>,
    dictated: boolean,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { inputRef, draftKey } = props;
  const canOperate = useAtomValue(
    serverEnvironment.sendOpenBotChannelMessage.permissionAtom(props.environmentId),
  );
  const composerRichTextEnabled = useClientSettings((settings) => settings.composerRichTextEnabled);
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const skillBotId = props.lead?.id ?? props.members[0]?.id ?? null;
  const botSkillsResult = useAtomValue(
    skillBotId
      ? serverEnvironment.openbotSkillsLive({
          environmentId: props.environmentId,
          input: { botId: skillBotId },
        })
      : EMPTY_OPENBOT_SKILLS_ATOM,
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const liveSkills = collectLiveChannelSkills(
    AsyncResult.getOrElse(botSkillsResult, () => null),
    serverConfig,
  );
  const label = props.directTo ? gt`Message ${{ name: props.directTo }}` : gt`Message the channel`;
  const composerBoxRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const pasteAsTextUntilRef = useRef(0);
  const { body, files: staged } = useChannelDraft(draftKey);
  const { text } = body;
  const [sending, setSending] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [caret, setCaret] = useState(text.length);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const listId = useId();
  const speechOwnerKey = JSON.stringify(["openbot-channel", draftKey]);
  const speech = useEnvironmentSpeechInput({
    environmentId: props.environmentId,
    ownerKey: speechOwnerKey,
    disabled: sending || !canOperate,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => {
      const snapshot = inputRef.current?.readSnapshot();
      const selection = inputRef.current?.readSelectionRange();
      const currentText = snapshot?.value ?? readChannelDraft(draftKey).body.text;
      return {
        text: currentText,
        selection: selection ?? { start: currentText.length, end: currentText.length },
      };
    },
    commitDraft: (nextText, selection) => {
      const clamped =
        nextText.length > OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH
          ? nextText.slice(0, OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH)
          : nextText;
      updateChannelDraft(draftKey, (current) => ({
        body: editOpenBotMentionDraft(current.body, clamped),
        dictated: true,
      }));
      const nextCursor = Math.min(selection.end, clamped.length);
      setCaret(nextCursor);
      inputRef.current?.requestSelectionRange(clamped, {
        start: Math.min(selection.start, clamped.length),
        end: nextCursor,
      });
    },
  });
  const dictationShortcutLabel = useDictationShortcut({
    keybindings,
    speech,
    disabled: sending || !canOperate,
    terminalOpen: false,
    modelPickerOpen: false,
  });
  const recording = speech.state.phase === "recording";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- OpenBot stops a reply being read aloud when the user dictates again
  useEffect(() => {
    if (recording) readAloudController.stop();
  }, [recording]);
  const canSend =
    canOperate &&
    !sending &&
    !speech.preparing &&
    (text.trim().length > 0 || staged.length > 0 || speech.blocksSubmission);
  const typed = typedMention(text, caret);
  const needle = typed?.query.toLowerCase() ?? "";
  const options =
    typed === null || typed.start === dismissedAt
      ? []
      : [
          ...props.members.filter((member) => member.name.toLowerCase().includes(needle)),
          ...(props.members.length > 1 && EVERYONE.startsWith(needle) ? [null] : []),
        ];
  const typedSkill = typed === null ? typedSlashSkill(text, caret) : null;
  const skillNeedle = typedSkill?.query.toLowerCase() ?? "";
  const skillOptions =
    typedSkill === null || typedSkill.start === dismissedAt
      ? []
      : liveSkills.filter(
          (skill) =>
            skill.name.toLowerCase().includes(skillNeedle) ||
            (skill.displayName?.toLowerCase().includes(skillNeedle) ?? false) ||
            (skill.description?.toLowerCase().includes(skillNeedle) ?? false),
        );
  const activeMenuCount = options.length > 0 ? options.length : skillOptions.length;
  const highlighted = Math.min(active, Math.max(activeMenuCount - 1, 0));

  const choose = (member: OpenBotBot | null) => {
    if (typed === null) return;
    const next = insertOpenBotMention(body, member, typed.start, caret);
    const at = caret + next.text.length - text.length;
    updateChannelDraft(draftKey, () => ({ body: next }));
    setCaret(at);
    setActive(0);
    inputRef.current?.requestSelectionRange(next.text, { start: at, end: at });
    requestAnimationFrame(() => inputRef.current?.focusAt(at));
  };

  const chooseSkill = (skill: ServerProviderSkill) => {
    if (typedSkill === null) return;
    const inserted = `/skill:${skill.name} `;
    const nextText = `${text.slice(0, typedSkill.start)}${inserted}${text.slice(caret)}`;
    const clamped =
      nextText.length > OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH
        ? nextText.slice(0, OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH)
        : nextText;
    const at = Math.min(typedSkill.start + inserted.length, clamped.length);
    updateChannelDraft(draftKey, () => ({ body: editOpenBotMentionDraft(body, clamped) }));
    setCaret(at);
    setActive(0);
    inputRef.current?.requestSelectionRange(clamped, { start: at, end: at });
    requestAnimationFrame(() => inputRef.current?.focusAt(at));
  };

  const attach = async (picked: ReadonlyArray<File>) => {
    if (!canOperate) return;
    await stageAndUploadChannelFiles({
      environmentId: props.environmentId,
      draftKey,
      picked,
      limitReachedTitle: gt`The attachment limit has been reached.`,
      messages,
    });
  };

  const detach = (attachment: StagedAttachment) => {
    releaseDraftAttachment(attachment);
    if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
    updateChannelDraft(draftKey, (current) => ({
      files: current.files.filter((candidate) => candidate !== attachment),
    }));
  };

  const replaceImage = async (imageId: string, editedFile: File): Promise<EditedImage | null> => {
    const existing = readChannelDraft(draftKey).files.find(
      (candidate): candidate is ComposerImageAttachment =>
        candidate.type === "image" && candidate.id === imageId,
    );
    if (!existing) return null;
    const prepared = await prepareImageForAttachment(
      editedFile,
      PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      { resize: false },
    );
    const nextFile = prepared.ok ? prepared.file : editedFile;
    if (nextFile.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      toastManager.add({
        type: "error",
        title: fileAttachmentTooLargeMessage(
          nextFile.name,
          PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
          messages,
        ),
      });
      return null;
    }
    releaseDraftAttachment(existing);
    URL.revokeObjectURL(existing.previewUrl);
    const nextPreviewUrl = URL.createObjectURL(nextFile);
    const replacement: ComposerImageAttachment = {
      ...existing,
      file: nextFile,
      mimeType: nextFile.type || existing.mimeType,
      sizeBytes: nextFile.size,
      previewUrl: nextPreviewUrl,
    };
    startAttachmentUpload({ environmentId: props.environmentId, image: replacement });
    updateChannelDraft(draftKey, (current) => ({
      files: current.files.map((candidate) => (candidate.id === imageId ? replacement : candidate)),
    }));
    return { file: nextFile, src: nextPreviewUrl };
  };

  const send = async () => {
    // Dictation may have written into the draft since this render.
    const draft = readChannelDraft(draftKey);
    if (!canOperate || sending || (draft.body.text.trim().length === 0 && draft.files.length === 0))
      return;
    setSending(true);
    const outgoing = draft.files;
    if (outgoing.length > 0) {
      await awaitAttachmentUploads(outgoing.map((attachment) => attachment.id));
      await refreshExpiredAttachmentUploads({
        environmentId: props.environmentId,
        images: outgoing,
      });
    }
    const attachments = getUploadedAttachments({
      environmentId: props.environmentId,
      images: outgoing,
    });
    if (attachments === null) {
      setSending(false);
      toastManager.add({
        type: "error",
        title: gt`Some files did not upload. Remove them or try again.`,
      });
      return;
    }
    const serializedText = serializeChannelCitations(
      serializeOpenBotMentionDraft(draft.body),
    ).trim();
    const dictated = draft.dictated === true;
    const outgoingIds = new Set(outgoing.map((attachment) => attachment.id));
    // Clear the composer immediately so optimistic messages feel instant while the server routes.
    // Keep staged uploads alive until send succeeds so the server can claim them and failures restore intact.
    updateChannelDraft(draftKey, (current) => ({
      body: current.body == draft.body ? emptyOpenBotMentionDraft : current.body,
      replyId: current.replyId == draft.replyId ? null : current.replyId,
      autoMentionAgentId: current.body == draft.body ? null : current.autoMentionAgentId,
      files: current.files.filter((candidate) => !outgoingIds.has(candidate.id)),
    }));
    setCaret(0);
    inputRef.current?.focus();

    const sent = await props.onSend(serializedText, attachments, dictated);
    setSending(false);
    if (sent) {
      for (const attachment of outgoing) {
        releaseDraftAttachment(attachment);
        if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
      }
    } else {
      updateChannelDraft(draftKey, (current) => ({
        body: current.body.text.length === 0 ? draft.body : current.body,
        replyId: current.replyId === null ? draft.replyId : current.replyId,
        autoMentionAgentId:
          current.body.text.length === 0
            ? (draft.autoMentionAgentId ?? null)
            : current.autoMentionAgentId,
        files: [
          ...outgoing,
          ...current.files.filter((candidate) => !outgoingIds.has(candidate.id)),
        ],
      }));
      setCaret(draft.body.text.length);
    }
    inputRef.current?.focus();
  };

  const applyListEdit = (
    listEdit: (value: string, start: number, end: number) => ComposerListEdit | null,
  ): boolean => {
    if (!composerRichTextEnabled) return false;
    const selection = inputRef.current?.readSelectionRange();
    const snapshot = inputRef.current?.readSnapshot();
    if (!selection || !snapshot || snapshot.value !== text) return false;
    const edit = listEdit(snapshot.value, selection.start, selection.end);
    if (!edit) return false;
    const nextText =
      snapshot.value.slice(0, edit.start) + edit.replacement + snapshot.value.slice(edit.end);
    const clamped =
      nextText.length > OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH
        ? nextText.slice(0, OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH)
        : nextText;
    const nextCursor = Math.min(edit.cursorAfter, clamped.length);
    updateChannelDraft(draftKey, () => ({ body: editOpenBotMentionDraft(body, clamped) }));
    setCaret(nextCursor);
    inputRef.current?.requestSelectionRange(clamped, { start: nextCursor, end: nextCursor });
    return true;
  };

  const onEditorChange = useStableCallback(
    (
      nextValue: string,
      nextCursor: number,
      _expandedCursor: number,
      _cursorAdjacentToMention: boolean,
      _contextIds: string[],
      textChanged: boolean,
    ) => {
      if (textChanged) {
        const clamped =
          nextValue.length > OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH
            ? nextValue.slice(0, OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH)
            : nextValue;
        updateChannelDraft(draftKey, () => ({
          body: editOpenBotMentionDraft(body, clamped),
          autoMentionAgentId: null,
        }));
        setDismissedAt(null);
        setActive(0);
        setCaret(Math.min(nextCursor, clamped.length));
        return;
      }
      setCaret(nextCursor);
    },
  );

  const onEditorCommandKeyDown = useStableCallback(
    (key: string, event: KeyboardEvent, isTaskItem = false): boolean => {
      if (event.isComposing || event.keyCode === 229) return false;
      if (activeMenuCount > 0) {
        if (
          (key === "ArrowDown" || key === "ArrowUp") &&
          !event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey
        ) {
          const step = key === "ArrowDown" ? 1 : -1;
          setActive((highlighted + step + activeMenuCount) % activeMenuCount);
          return true;
        }
        if (
          (key === "Enter" || key === "Tab") &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey
        ) {
          if (options.length > 0) {
            choose(options[highlighted] ?? null);
          } else {
            const pickedSkill = skillOptions[highlighted];
            if (pickedSkill) chooseSkill(pickedSkill);
          }
          return true;
        }
        if (key === "Escape") {
          setDismissedAt(typed?.start ?? typedSkill?.start ?? null);
          return true;
        }
      }
      if (key === "Tab" && event.shiftKey) {
        return applyListEdit(listOutdentForTab);
      }
      const wantsSend =
        key === "Enter" &&
        !event.altKey &&
        !event.shiftKey &&
        (composerRequiresModifier(sendShortcut, readChannelDraft(draftKey).body.text)
          ? event.metaKey || event.ctrlKey
          : !event.metaKey && !event.ctrlKey);
      if (wantsSend) {
        if (!event.repeat) speech.submitAfterDictation(() => void send());
        return true;
      }
      if (key === "Enter" && isTaskItem) return false;
      if (key === "Enter" || (key === "Tab" && !event.shiftKey)) {
        return applyListEdit(
          key === "Enter"
            ? (value, start, end) => (start === end ? listContinuationForEnter(value, start) : null)
            : listIndentForTab,
        );
      }
      return false;
    },
  );

  const onEditorPaste = useStableCallback(
    (
      event: React.ClipboardEvent<HTMLElement>,
      _readClipboard: (plainTextOnly: boolean) => PastedComposerClipboard,
    ) => {
      if (speech.freezesEditor) {
        event.preventDefault();
        return;
      }
      const { files, folders, unreadyImages } = splitTransferredFiles(event.clipboardData);
      const bypassAutoAttachment = Date.now() <= pasteAsTextUntilRef.current;
      pasteAsTextUntilRef.current = 0;
      if (
        clipboardImageNotReady({
          types: event.clipboardData.types,
          files,
          folders,
          unreadyImages,
        })
      ) {
        event.preventDefault();
        event.stopPropagation();
        toastManager.add({
          type: "error",
          title: gt`The pasted image has not finished copying. Paste again in a moment.`,
        });
        return;
      }
      const plainText = event.clipboardData.getData("text/plain");
      const htmlImageContent =
        files.length > 0 && plainText.length > 0
          ? clipboardHtmlImageContent(event.clipboardData.getData("text/html"))
          : "none";
      if (
        files.length > 0 &&
        shouldHandleComposerAttachmentPaste({
          files,
          plainText,
          bypassAutoAttachment,
          htmlIsOnlyImage: htmlImageContent === "only-image",
        })
      ) {
        event.preventDefault();
        event.stopPropagation();
        void attach(files);
        return;
      }
      const imagesBesideText = imagesToAttachBesidePastedText({
        files,
        plainText,
        bypassAutoAttachment,
        htmlHasImageAndText: htmlImageContent === "image-and-text",
      });
      if (imagesBesideText.length > 0) {
        void attach(imagesBesideText);
      }
    },
  );

  const mention = (member: OpenBotBot | null) => {
    const current = readChannelDraft(draftKey);
    const first = current.body.mentions[0];
    if (
      member
        ? first?.start == 0 && first.id == member.id
        : /^@everyone(?:\s|$)/iu.test(current.body.text)
    ) {
      updateChannelDraft(draftKey, () => ({ autoMentionAgentId: null }));
      return;
    }
    const replaceEnd =
      leadingAutoMentionReplaceEnd(current) ??
      current.body.text.length - current.body.text.trimStart().length;
    const next = insertOpenBotMention(current.body, member, 0, replaceEnd);
    updateChannelDraft(draftKey, () => ({ body: next, autoMentionAgentId: null }));
    setCaret(next.text.length);
    inputRef.current?.requestSelectionRange(next.text, {
      start: next.text.length,
      end: next.text.length,
    });
    requestAnimationFrame(() => inputRef.current?.focusAtEnd());
  };

  const quickMention = (member: OpenBotBot | null) => {
    const next = appendOpenBotMention(body, member);
    if (next !== body) {
      updateChannelDraft(draftKey, () => ({ body: next }));
      setCaret(next.text.length);
      inputRef.current?.requestSelectionRange(next.text, {
        start: next.text.length,
        end: next.text.length,
      });
    }
    requestAnimationFrame(() => inputRef.current?.focusAtEnd());
  };

  const showQuickMentionBar = !props.directTo && props.members.length > 0;
  const channelId = props.directTo ? null : channelIdFromDraftKey(draftKey, props.environmentId);

  return (
    <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1.5 pb-4 [--chat-composer-drawer-inset:1.375rem]">
      <ComposerBanner.Dock>
        <ComposerBanner.Column>
          <ReadAloudBar />
        </ComposerBanner.Column>
      </ComposerBanner.Dock>
      {showQuickMentionBar ? (
        <div
          role="group"
          aria-label={gt`Quick mention members`}
          className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          <span
            aria-hidden
            className="inline-flex shrink-0 items-center text-xs text-muted-foreground"
          >
            <AtSignIcon className="size-3.5" />
          </span>
          {props.members.map((member) => (
            <button
              key={member.id}
              type="button"
              disabled={!canOperate}
              onClick={() => quickMention(member)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-64"
            >
              <MemberAvatar
                id={member.id}
                name={member.name}
                environmentId={props.environmentId}
                avatarUrl={member.avatarUrl}
                avatarHue={member.avatarHue}
                avatarSeed={member.avatarSeed}
                className="size-4 text-3xs"
              />
              <span className="max-w-32 truncate">@{member.name}</span>
            </button>
          ))}
          {props.members.length > 1 ? (
            <button
              type="button"
              disabled={!canOperate}
              onClick={() => quickMention(null)}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-64"
            >
              <UsersIcon aria-hidden className="size-3" />
              <span>@everyone</span>
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        ref={composerBoxRef}
        className={cn(
          "relative rounded-2xl border bg-card shadow-xs/5 focus-within:border-ring",
          isDragOver && "border-primary/70 ring-2 ring-primary/25",
        )}
        onKeyDownCapture={(event) => {
          if (isPasteAsTextShortcut(event.nativeEvent, isMacPlatform(navigator.platform))) {
            pasteAsTextUntilRef.current = Date.now() + 750;
          }
        }}
        onDragEnter={(event) => {
          if (props.suppressDragDrop || !canOperate || !event.dataTransfer.types.includes("Files"))
            return;
          dragDepthRef.current += 1;
          setIsDragOver(true);
        }}
        onDragOver={(event) => {
          if (props.suppressDragDrop || !canOperate) return;
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDragLeave={(event) => {
          if (props.suppressDragDrop || !canOperate || !event.dataTransfer.types.includes("Files"))
            return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragOver(false);
        }}
        onDrop={(event) => {
          if (props.suppressDragDrop || !canOperate) return;
          dragDepthRef.current = 0;
          setIsDragOver(false);
          if (event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          void attach(Array.from(event.dataTransfer.files));
        }}
      >
        {options.length > 0 ? (
          <ul
            id={listId}
            role="listbox"
            aria-label={gt`Members`}
            className="absolute inset-x-2 bottom-full z-10 mb-1 max-h-60 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg/5"
          >
            {options.map((member, index) => (
              <li
                key={member?.id ?? EVERYONE}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === highlighted}
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(member);
                }}
                onMouseEnter={() => setActive(index)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-sm",
                  index === highlighted && "bg-accent text-accent-foreground",
                )}
              >
                {member ? (
                  <>
                    <MemberAvatar
                      id={member.id}
                      name={member.name}
                      environmentId={props.environmentId}
                      avatarUrl={member.avatarUrl}
                      avatarHue={member.avatarHue}
                      avatarSeed={member.avatarSeed}
                      className="size-5 text-3xs"
                    />
                    <span className="min-w-0 truncate">{member.name}</span>
                    {member.title.length > 0 ? (
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {member.title}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <UsersIcon aria-hidden className="size-4 text-muted-foreground" />
                    <T context="mention every member of the channel">Everyone</T>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : skillOptions.length > 0 ? (
          <ul
            id={listId}
            role="listbox"
            aria-label={gt`Skills`}
            className="absolute inset-x-2 bottom-full z-10 mb-1 max-h-60 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg/5"
          >
            {skillOptions.map((skill, index) => (
              <li
                key={skill.name}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === highlighted}
                onMouseDown={(event) => {
                  event.preventDefault();
                  chooseSkill(skill);
                }}
                onMouseEnter={() => setActive(index)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-sm",
                  index === highlighted && "bg-accent text-accent-foreground",
                )}
              >
                <PuzzleIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="shrink-0 font-mono text-xs">/skill:{skill.name}</span>
                {skill.description ? (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">
                    {skill.description}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {props.reply ? (
          <div className="flex items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
            <span className="shrink-0">
              <T>
                Replying to{" "}
                <span className="font-medium text-foreground">
                  <Var>{props.reply.author.name}</Var>
                </span>
              </T>
            </span>
            <span className="min-w-0 flex-1 truncate">
              <ChannelQuote text={props.reply.message.text} />
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Cancel reply`}
              onClick={() =>
                updateChannelDraft(draftKey, (current) => {
                  const autoEnd = leadingAutoMentionReplaceEnd(current);
                  const stripUntouchedMention =
                    autoEnd !== null && current.body.text.slice(autoEnd).trim().length === 0;
                  return {
                    replyId: null,
                    ...(stripUntouchedMention
                      ? { body: emptyOpenBotMentionDraft, autoMentionAgentId: null }
                      : {}),
                  };
                })
              }
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        <StagedAttachmentList
          environmentId={props.environmentId}
          attachments={staged}
          disabled={sending}
          onRemove={detach}
          onReplaceImage={replaceImage}
          className="px-3 pt-3"
        />
        <div className="relative px-3.5 pt-3 pb-1 text-sm">
          {speech.state.phase === "recording" || speech.state.phase === "transcribing" ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-1 flex justify-center">
              <ComposerDictationLevelPill ownerKey={speechOwnerKey} live={recording} />
            </div>
          ) : null}
          <ComposerPromptEditor
            draftKey={draftKey}
            editorRef={inputRef}
            ariaLabel={label}
            placeholder={
              props.lead ? gt`Message ${{ name: props.lead.name }}, or @ a member` : label
            }
            suggestionListId={activeMenuCount > 0 ? listId : undefined}
            activeSuggestionId={activeMenuCount > 0 ? `${listId}-${highlighted}` : undefined}
            richTextEnabled={composerRichTextEnabled}
            inlineChips="citations-only"
            value={text}
            cursor={caret}
            contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
            skills={liveSkills}
            onCitationDraftSave={(replacedValue, savedValue) => {
              updateChannelDraft(draftKey, (current) =>
                current.body.text === replacedValue
                  ? { body: editOpenBotMentionDraft(current.body, savedValue) }
                  : {},
              );
            }}
            onCitationSubmitAndSend={() => {
              if (!canSend) return false;
              speech.submitAfterDictation(() => void send());
              return true;
            }}
            disabled={!canOperate || sending || speech.freezesEditor}
            className="max-h-60 min-h-11"
            onChange={onEditorChange}
            onCommandKeyDown={onEditorCommandKeyDown}
            onPaste={onEditorPaste}
          />
        </div>
        <div className="flex items-center gap-1 px-2 pb-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-label={gt`Files to attach`}
            onChange={(event) => {
              void attach(Array.from(event.target.files ?? []));
              // The same file can be picked again after it is removed.
              event.target.value = "";
            }}
          />
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={!canOperate}
            aria-label={gt`Attach files`}
            onClick={() => fileInputRef.current?.click()}
          >
            <PaperclipIcon aria-hidden />
          </Button>
          {!props.directTo && (
            <Menu>
              <MenuTrigger
                render={<Button size="icon-sm" variant="ghost" aria-label={gt`Mention a member`} />}
                disabled={!canOperate || props.members.length === 0}
              >
                <AtSignIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="start" side="top">
                {props.members.map((member) => (
                  <MenuItem key={member.id} onClick={() => mention(member)}>
                    <MemberAvatar
                      id={member.id}
                      name={member.name}
                      environmentId={props.environmentId}
                      avatarUrl={member.avatarUrl}
                      avatarHue={member.avatarHue}
                      avatarSeed={member.avatarSeed}
                      className="size-5 text-3xs"
                    />
                    <span className="min-w-0 truncate">{member.name}</span>
                    {member.id === props.lead?.id ? (
                      <span className="ms-auto text-xs text-muted-foreground">
                        <T>Lead</T>
                      </span>
                    ) : null}
                  </MenuItem>
                ))}
                {props.members.length > 1 ? (
                  <>
                    <MenuSeparator />
                    <MenuItem onClick={() => mention(null)}>
                      <UsersIcon aria-hidden />
                      <T context="mention every member of the channel">Everyone</T>
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          )}
          <span className="min-w-0 flex-1" />
          {speech.available || speech.state.phase !== "idle" ? (
            <ComposerSpeechControls
              size="compact"
              state={speech.state}
              shortcutLabel={dictationShortcutLabel}
              disabled={!canOperate || sending}
              onStart={() => void speech.start()}
              onPrewarm={speech.prewarm}
              onStop={() => void speech.stop()}
              onCancel={speech.cancel}
              onSkipPostProcessing={speech.skipPostProcessing}
            />
          ) : null}
          <VoiceInputSetup
            environmentId={speech.transcriptionEnvironmentId}
            open={speech.setup.open}
            step={speech.setup.step}
            status={speech.status}
            model={speech.setup.model}
            language={speech.setup.language}
            downloading={speech.setup.downloading}
            error={speech.setup.error}
            onOpenChange={speech.setup.setOpen}
            onRetryCatalog={speech.setup.retryCatalog}
            onDownload={() => void speech.setup.download()}
            onCancelDownload={() => void speech.setup.cancelDownload()}
            onStartRecording={() => void speech.setup.startRecording()}
          />
          <Button
            size="icon-sm"
            aria-label={sending ? gt`Sending` : gt`Send`}
            disabled={!canSend}
            onClick={() => speech.submitAfterDictation(() => void send())}
          >
            {sending ? <Spinner /> : <ArrowUpIcon aria-hidden />}
          </Button>
        </div>
      </div>
      {showQuickMentionBar ? (
        channelId !== null &&
        (props.decisionRoutingEnabled === undefined || props.workingCount === undefined) ? (
          <LiveChannelComposerStatus
            environmentId={props.environmentId}
            channelId={channelId}
            members={props.members}
            lead={props.lead}
            decisionRoutingEnabled={props.decisionRoutingEnabled}
            workingCount={props.workingCount}
          />
        ) : (
          <ChannelComposerStatusLine
            environmentId={props.environmentId}
            members={props.members}
            lead={props.lead}
            decisionRoutingEnabled={props.decisionRoutingEnabled}
            workingCount={props.workingCount ?? 0}
          />
        )
      ) : null}
    </div>
  );
}

function LiveChannelComposerStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly lead: OpenBotBot | undefined;
  readonly decisionRoutingEnabled?: boolean | undefined;
  readonly workingCount?: number | undefined;
}) {
  const result = useAtomValue(
    serverEnvironment.openbotChannelLive({
      environmentId: props.environmentId,
      input: { channelId: props.channelId },
    }),
  );
  const page = AsyncResult.getOrElse(result, () => null);
  const decisionRoutingEnabled =
    props.decisionRoutingEnabled ?? page?.channel.decisionRoutingEnabled;
  const workingCount = props.workingCount ?? (page ? openBotChannelWorkerIds(page).length : 0);
  return (
    <ChannelComposerStatusLine
      environmentId={props.environmentId}
      members={props.members}
      lead={props.lead}
      decisionRoutingEnabled={decisionRoutingEnabled}
      workingCount={workingCount}
    />
  );
}

function ChannelComposerStatusLine(props: {
  readonly environmentId: EnvironmentId;
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly lead: OpenBotBot | undefined;
  readonly decisionRoutingEnabled: boolean | undefined;
  readonly workingCount: number;
}) {
  const settings = useEnvironmentSettings(props.environmentId);
  const decisionConfigured = settings.channelDecisionModel !== null;
  const decisionActive =
    decisionConfigured && props.decisionRoutingEnabled !== false && props.members.length >= 2;
  const memberCount = props.members.length;
  return (
    <div className="mt-1.5 flex min-h-5 items-center justify-between gap-3 px-1 text-xs leading-5 text-muted-foreground">
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        {decisionActive ? (
          <>
            <RouteIcon aria-hidden className="size-3 shrink-0 text-primary" />
            <span className="truncate">
              <T>
                Auto-dispatched by decision model ·{" "}
                <Plural
                  n={memberCount}
                  one={
                    <>
                      <Var>{memberCount}</Var> bot
                    </>
                  }
                >
                  <Var>{memberCount}</Var> bots
                </Plural>
              </T>
            </span>
          </>
        ) : props.lead ? (
          <span className="truncate">
            <T>
              Routed to <Var>{props.lead.name}</Var> ·{" "}
              <Plural
                n={memberCount}
                one={
                  <>
                    <Var>{memberCount}</Var> bot
                  </>
                }
              >
                <Var>{memberCount}</Var> bots
              </Plural>
            </T>
          </span>
        ) : (
          <span className="truncate">
            <T>
              Use @ to mention a bot ·{" "}
              <Plural
                n={memberCount}
                one={
                  <>
                    <Var>{memberCount}</Var> bot
                  </>
                }
              >
                <Var>{memberCount}</Var> bots
              </Plural>
            </T>
          </span>
        )}
      </span>
      {props.workingCount > 0 ? (
        <span className="inline-flex shrink-0 items-center gap-1.5 tabular-nums text-foreground">
          <span aria-hidden className="size-1.5 rounded-full bg-success" />
          <T>
            <Plural
              n={props.workingCount}
              one={
                <>
                  <Var>{props.workingCount}</Var> bot working
                </>
              }
            >
              <Var>{props.workingCount}</Var> bots working
            </Plural>
          </T>
        </span>
      ) : null}
    </div>
  );
}

function StagedUploadProgressLabel({
  id,
  upload,
  fallback,
}: {
  readonly id: string;
  readonly upload: AttachmentUploadState | undefined;
  readonly fallback?: string;
}) {
  return useAttachmentUploadProgress(id, upload) ?? fallback ?? null;
}

function StagedVideoThumb({ file }: { readonly file: File }) {
  const setVideo = (video: HTMLVideoElement | null) => {
    if (!video) return;
    return attachVideoThumbnail(video, file);
  };
  return (
    <video
      ref={setVideo}
      muted
      playsInline
      preload="metadata"
      aria-hidden="true"
      onLoadedMetadata={(event) => prepareVideoFirstFrame(event.currentTarget)}
      className="pointer-events-none absolute inset-0 size-full object-cover"
    />
  );
}

/** Picked files waiting to send, each with preview, upload progress/retry, and a remove button. */
export function StagedAttachmentList(props: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly attachments: ReadonlyArray<StagedAttachment>;
  readonly disabled: boolean;
  readonly onRemove: (attachment: StagedAttachment) => void;
  readonly onReplaceImage?:
    | ((imageId: string, file: File) => Promise<EditedImage | null>)
    | undefined;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const uploads = useAttachmentUploadStore((store) => store.uploadsByImageId);
  const [expandedMedia, setExpandedMedia] = useState<ExpandedImagePreview | null>(null);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);

  if (props.attachments.length === 0) return null;

  const images = props.attachments.filter(
    (attachment): attachment is ComposerImageAttachment => attachment.type === "image",
  );
  const videos = props.attachments.filter(
    (attachment): attachment is ComposerFileAttachment =>
      attachment.type === "file" && attachment.file !== undefined && isVideoAttachment(attachment),
  );
  const otherFiles = props.attachments.filter(
    (attachment): attachment is ComposerFileAttachment =>
      attachment.type === "file" &&
      !(attachment.file !== undefined && isVideoAttachment(attachment)),
  );
  const previewFile =
    previewFileId === null ? null : (otherFiles.find((file) => file.id === previewFileId) ?? null);

  return (
    <>
      <ul className={cn("flex flex-col gap-2", props.className)} aria-label={gt`Attached files`}>
        {images.length > 0 || videos.length > 0 ? (
          <li className="flex flex-wrap gap-2">
            {images.map((attachment) => {
              const upload = uploads[attachment.id];
              return (
                <div
                  key={attachment.id}
                  className={cn(
                    "group/attachment relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border bg-background",
                    upload?.status === "failed" ? "border-destructive" : "border-border/80",
                  )}
                >
                  <button
                    type="button"
                    className="block size-full cursor-zoom-in"
                    aria-label={gt`Preview ${{ name: attachment.name }}`}
                    onClick={() => {
                      const preview = buildExpandedImagePreview(
                        images,
                        attachment.id,
                        undefined,
                        props.onReplaceImage,
                      );
                      if (preview) setExpandedMedia(preview);
                    }}
                  >
                    <ComposerImageThumbnail
                      file={attachment.file}
                      alt={attachment.name}
                      className="size-full object-cover"
                      fallback={
                        isHeicImageFile({ name: attachment.name, type: attachment.mimeType }) ? (
                          <AttachmentImage
                            name={attachment.name}
                            mimeType={attachment.mimeType}
                            src={attachment.previewUrl}
                            alt={attachment.name}
                            className="size-full object-cover"
                          />
                        ) : (
                          <span
                            role="img"
                            aria-label={gt`Image attachment`}
                            className="flex size-full items-center justify-center p-3 text-muted-foreground"
                          >
                            <ImageIcon aria-hidden="true" className="size-4" />
                          </span>
                        )
                      }
                    />
                  </button>
                  {upload?.status === "uploading" ? (
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 px-1 py-0.5 text-center text-3xs font-medium text-white tabular-nums">
                      <StagedUploadProgressLabel id={attachment.id} upload={upload} />
                    </span>
                  ) : null}
                  {upload?.status === "failed" ? (
                    props.environmentId ? (
                      <SharedTooltipTrigger
                        render={
                          <Button
                            variant="overlay"
                            size="icon-xs"
                            className="absolute bottom-1 left-1"
                            disabled={props.disabled}
                            aria-label={gt`Retry upload for ${{ name: attachment.name }}`}
                            onClick={() => {
                              if (!props.environmentId) return;
                              retryAttachmentUpload({
                                environmentId: props.environmentId,
                                image: attachment,
                              });
                            }}
                          />
                        }
                        label={attachmentUploadFailureText(upload, m)}
                      >
                        <RefreshIcon />
                      </SharedTooltipTrigger>
                    ) : (
                      <SharedTooltipTrigger
                        render={
                          <span className="absolute bottom-1 left-1 flex rounded bg-black/65 p-0.5 text-destructive" />
                        }
                        label={attachmentUploadFailureText(upload, m)}
                      >
                        <CircleAlertIcon aria-label={upload.reason} className="size-3.5" />
                      </SharedTooltipTrigger>
                    )
                  ) : null}
                  <Button
                    disabled={props.disabled}
                    variant="media-close"
                    size="icon-xs"
                    className="absolute top-1 right-1"
                    aria-label={gt`Remove ${{ name: attachment.name }}`}
                    onClick={() => props.onRemove(attachment)}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </div>
              );
            })}
            {videos.map((attachment) => {
              const upload = uploads[attachment.id];
              return (
                <div
                  key={attachment.id}
                  className={cn(
                    "group/attachment relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border bg-background",
                    upload?.status === "failed" ? "border-destructive" : "border-border/80",
                  )}
                >
                  <button
                    type="button"
                    className="relative block size-full cursor-zoom-in"
                    aria-label={gt`Preview ${{ name: attachment.name }}`}
                    onClick={() => {
                      const preview = buildExpandedImagePreview([attachment], attachment.id);
                      if (preview) setExpandedMedia(preview);
                    }}
                  >
                    {attachment.file ? <StagedVideoThumb file={attachment.file} /> : null}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-white">
                      <PlayIcon aria-hidden="true" className="size-4 fill-current" />
                    </span>
                  </button>
                  {upload?.status === "uploading" ? (
                    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 px-1 py-0.5 text-center text-3xs font-medium text-white tabular-nums">
                      <StagedUploadProgressLabel id={attachment.id} upload={upload} />
                    </span>
                  ) : null}
                  {upload?.status === "failed" && props.environmentId ? (
                    <SharedTooltipTrigger
                      render={
                        <Button
                          variant="overlay"
                          size="icon-xs"
                          className="absolute bottom-1 left-1"
                          disabled={props.disabled}
                          aria-label={gt`Retry upload for ${{ name: attachment.name }}`}
                          onClick={() => {
                            if (!props.environmentId) return;
                            retryAttachmentUpload({
                              environmentId: props.environmentId,
                              image: attachment,
                            });
                          }}
                        />
                      }
                      label={attachmentUploadFailureText(upload, m)}
                    >
                      <RefreshIcon />
                    </SharedTooltipTrigger>
                  ) : null}
                  <Button
                    disabled={props.disabled}
                    variant="media-close"
                    size="icon-xs"
                    className="absolute top-1 right-1"
                    aria-label={gt`Remove ${{ name: attachment.name }}`}
                    onClick={() => props.onRemove(attachment)}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </div>
              );
            })}
          </li>
        ) : null}
        {otherFiles.map((attachment) => {
          const upload = uploads[attachment.id];
          return (
            <li
              key={attachment.id}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-lg border bg-background/70 px-2.5 py-1.5 text-sm",
                upload?.status === "failed" ? "border-destructive" : "border-border/80",
              )}
            >
              <PierreEntryIcon pathValue={attachment.name} kind="file" theme={resolvedTheme} />
              <button
                type="button"
                dir={textDirection(attachment.name)}
                aria-label={gt`Preview ${{ name: attachment.name }}`}
                onClick={() => setPreviewFileId(attachment.id)}
                className="min-w-0 flex-1 cursor-pointer truncate text-left hover:underline focus-visible:outline-2"
              >
                {attachment.name}
              </button>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {upload?.status === "uploading" ? (
                  <StagedUploadProgressLabel
                    id={attachment.id}
                    upload={upload}
                    fallback={formatAttachmentSize(attachment.sizeBytes, m, locale)}
                  />
                ) : (
                  formatAttachmentSize(attachment.sizeBytes, m, locale)
                )}
              </span>
              {upload?.status === "uploading" ? (
                <Spinner aria-hidden className="size-3.5 shrink-0" />
              ) : upload?.status === "failed" ? (
                props.environmentId ? (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={props.disabled}
                        aria-label={gt`Retry upload for ${{ name: attachment.name }}`}
                        onClick={() => {
                          if (!props.environmentId) return;
                          retryAttachmentUpload({
                            environmentId: props.environmentId,
                            image: attachment,
                          });
                        }}
                      />
                    }
                    label={attachmentUploadFailureText(upload, m)}
                  >
                    <RefreshIcon />
                  </SharedTooltipTrigger>
                ) : (
                  <SharedTooltipTrigger
                    render={<span className="flex shrink-0 text-destructive" />}
                    label={attachmentUploadFailureText(upload, m)}
                  >
                    <CircleAlertIcon aria-label={upload.reason} className="size-3.5" />
                  </SharedTooltipTrigger>
                )
              ) : null}
              <Button
                disabled={props.disabled}
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove ${{ name: attachment.name }}`}
                onClick={() => props.onRemove(attachment)}
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          );
        })}
      </ul>
      {expandedMedia ? (
        <ExpandedImageDialog preview={expandedMedia} onClose={() => setExpandedMedia(null)} />
      ) : null}
      {previewFile ? (
        <ComposerFilePreviewDialog
          file={previewFile}
          onRemove={(fileId) => {
            const target = props.attachments.find((candidate) => candidate.id === fileId);
            if (target) props.onRemove(target);
          }}
          onPreviewFileIdChange={setPreviewFileId}
        />
      ) : null}
    </>
  );
}
