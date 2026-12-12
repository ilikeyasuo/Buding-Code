import {
  type ChatAttachment,
  type EnvironmentId,
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  type OpenBotBot,
  type OpenBotChannelMessage,
} from "@t3tools/contracts";
import { ChannelQuote } from "./ChannelQuote";
import {
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  insertOpenBotMention,
  serializeOpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpIcon,
  AtSignIcon,
  CircleAlertIcon,
  PaperclipIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";

import { type StagedAttachment, useChannelDraft, updateChannelDraft } from "./channelDraftStore";
import { useTheme } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachment,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { cn, randomUUID } from "../../lib/utils";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { MemberAvatar } from "./ChannelAvatar";

/** The `@name` being typed right before the caret, if any. */
function typedMention(text: string, caret: number) {
  const match = /(?:^|\s)@([^\s@]{0,40})$/u.exec(text.slice(0, caret));
  return match ? { query: match[1]!, start: caret - match[1]!.length - 1 } : null;
}

const EVERYONE = "everyone";

function stageAttachment(picked: File): StagedAttachment {
  if (classifyComposerAttachmentFile(picked) === "image") {
    const file = normalizeComposerImageFileMimeType(picked);
    return {
      type: "image",
      id: randomUUID(),
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
      previewUrl: URL.createObjectURL(file),
    };
  }
  return {
    type: "file",
    id: randomUUID(),
    name: picked.name,
    mimeType: composerFileAttachmentMimeType(picked),
    sizeBytes: picked.size,
    file: picked,
  };
}

export function ChannelComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly inputRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly lead: OpenBotBot | undefined;
  readonly reply: OpenBotChannelMessage | null;
  readonly onSend: (text: string, attachments: ReadonlyArray<ChatAttachment>) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const { inputRef, draftKey } = props;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { body, files: staged, replyId } = useChannelDraft(draftKey);
  const { text } = body;
  const uploads = useAttachmentUploadStore((store) => store.uploadsByImageId);
  const [sending, setSending] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const listId = useId();
  const canSend = !sending && (text.trim().length > 0 || staged.length > 0);
  const typed = typedMention(text, caret);
  const needle = typed?.query.toLowerCase() ?? "";
  const options =
    typed === null || typed.start === dismissedAt
      ? []
      : [
          ...props.members.filter((member) => member.name.toLowerCase().includes(needle)),
          ...(props.members.length > 1 && EVERYONE.startsWith(needle) ? [null] : []),
        ];
  const highlighted = Math.min(active, options.length - 1);
  const choose = (member: OpenBotBot | null) => {
    if (typed === null) return;
    const next = insertOpenBotMention(body, member, typed.start, caret);
    const at = caret + next.text.length - text.length;
    updateChannelDraft(draftKey, () => ({ body: next }));
    setCaret(at);
    setActive(0);
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(at, at));
  };

  const attach = (picked: ReadonlyArray<File>) => {
    const added = picked.map(stageAttachment);
    for (const image of added) startAttachmentUpload({ environmentId: props.environmentId, image });
    updateChannelDraft(draftKey, (current) => ({ files: [...current.files, ...added] }));
  };
  const detach = (attachment: StagedAttachment) => {
    releaseDraftAttachment(attachment);
    if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
    updateChannelDraft(draftKey, (current) => ({
      files: current.files.filter((candidate) => candidate !== attachment),
    }));
  };

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const sending = staged;
    await awaitAttachmentUploads(sending.map((attachment) => attachment.id));
    const attachments = getUploadedAttachments({
      environmentId: props.environmentId,
      images: sending,
    });
    if (attachments === null) {
      setSending(false);
      toastManager.add({
        type: "error",
        title: gt`Some files did not upload. Remove them or try again.`,
      });
      return;
    }
    const sent = await props.onSend(serializeOpenBotMentionDraft(body).trim(), attachments);
    setSending(false);
    if (sent) {
      updateChannelDraft(draftKey, (current) => ({
        body: current.body == body ? emptyOpenBotMentionDraft : current.body,
        replyId: current.replyId == replyId ? null : current.replyId,
      }));
      for (const attachment of sending) detach(attachment);
    }
    inputRef.current?.focus();
  };
  const mention = (member: OpenBotBot | null) => {
    const first = body.mentions[0];
    if (member ? first?.start == 0 && first.id == member.id : /^@everyone(?:\s|$)/iu.test(text))
      return;
    updateChannelDraft(draftKey, () => ({
      body: insertOpenBotMention(body, member, 0, text.length - text.trimStart().length),
    }));
    inputRef.current?.focus();
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-4">
      <div
        className="relative rounded-2xl border bg-card shadow-xs/5 focus-within:border-ring"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          attach(Array.from(event.dataTransfer.files));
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
              onClick={() => updateChannelDraft(draftKey, () => ({ replyId: null }))}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        {staged.length > 0 ? (
          <ul className="flex flex-wrap gap-2 px-3 pt-3" aria-label={gt`Attached files`}>
            {staged.map((attachment) => {
              const upload = uploads[attachment.id];
              return (
                <li
                  key={attachment.id}
                  className={cn(
                    "relative flex h-12 min-w-0 items-center gap-2 overflow-hidden rounded-lg border bg-background/70 pe-1",
                    upload?.status === "failed" && "border-destructive",
                  )}
                >
                  {attachment.type === "image" ? (
                    <img
                      alt={attachment.name}
                      src={attachment.previewUrl}
                      className="size-12 shrink-0 object-cover"
                    />
                  ) : (
                    <span className="flex min-w-0 items-center gap-2 ps-2 text-sm">
                      <PierreEntryIcon
                        pathValue={attachment.name}
                        kind="file"
                        theme={resolvedTheme}
                      />
                      <span className="max-w-40 truncate">{attachment.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {formatAttachmentSize(attachment.sizeBytes, m, locale)}
                      </span>
                    </span>
                  )}
                  {upload?.status === "uploading" ? (
                    <Spinner aria-hidden className="size-3.5 shrink-0" />
                  ) : upload?.status === "failed" ? (
                    <SharedTooltipTrigger
                      render={<span className="flex shrink-0 text-destructive" />}
                      label={upload.reason}
                    >
                      <CircleAlertIcon aria-label={upload.reason} className="size-3.5" />
                    </SharedTooltipTrigger>
                  ) : null}
                  <Button
                    disabled={sending}
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Remove ${{ name: attachment.name }}`}
                    onClick={() => detach(attachment)}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <textarea
          ref={inputRef}
          aria-label={gt`Message the channel`}
          placeholder={
            props.lead
              ? gt`Message ${{ name: props.lead.name }}, or @ a member`
              : gt`Message the channel`
          }
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-activedescendant={options.length > 0 ? `${listId}-${highlighted}` : undefined}
          aria-autocomplete="list"
          className="field-sizing-content max-h-60 min-h-11 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm outline-none placeholder:text-muted-foreground/72"
          rows={1}
          value={text}
          maxLength={OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH}
          onChange={(event) => {
            const value = event.target.value;
            updateChannelDraft(draftKey, () => ({ body: editOpenBotMentionDraft(body, value) }));
            setDismissedAt(null);
            setCaret(event.target.selectionStart);
            setActive(0);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            const pasted = Array.from(event.clipboardData.files);
            const hasImage = pasted.some((file) => file.type.startsWith("image/"));
            if (pasted.length === 0) return;
            if (!hasImage && event.clipboardData.getData("text/plain") !== "") return;
            event.preventDefault();
            attach(pasted);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (options.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                return setActive((highlighted + step + options.length) % options.length);
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                return choose(options[highlighted] ?? null);
              }
              if (event.key === "Escape") {
                event.preventDefault();
                return setDismissedAt(typed?.start ?? null);
              }
            }
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            void send();
          }}
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            aria-label={gt`Files to attach`}
            onChange={(event) => {
              attach(Array.from(event.target.files ?? []));
              // The same file can be picked again after it is removed.
              event.target.value = "";
            }}
          />
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Attach files`}
            onClick={() => fileInputRef.current?.click()}
          >
            <PaperclipIcon aria-hidden />
          </Button>
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label={gt`Mention a member`} />}
              disabled={props.members.length === 0}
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
          <span className="min-w-0 flex-1" />
          <Button
            size="icon-sm"
            aria-label={gt`Send`}
            disabled={!canSend}
            onClick={() => void send()}
          >
            <ArrowUpIcon aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}
