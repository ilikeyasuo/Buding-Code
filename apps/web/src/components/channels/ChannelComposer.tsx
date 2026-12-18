import { useAtomValue } from "@effect/atom-react";
import {
  type ChatAttachment,
  type EnvironmentId,
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  type OpenBotBot,
  type OpenBotChannelMessage,
  openBotChannelWorkerIds,
} from "@t3tools/contracts";
import { ChannelQuote } from "./ChannelQuote";
import {
  appendOpenBotMention,
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  insertOpenBotMention,
  serializeOpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { AsyncResult } from "effect/reactivity";
import { Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpIcon,
  AtSignIcon,
  CircleAlertIcon,
  PaperclipIcon,
  RouteIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import {
  readChannelDraft,
  stageAttachment,
  type StagedAttachment,
  useChannelDraft,
  updateChannelDraft,
} from "./channelDraftStore";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { readAloudController } from "../../speech/readAloud";
import { TextFieldSpeechControls, useTextFieldSpeech } from "../../speech/useTextFieldSpeech";
import { useTheme } from "../../hooks/useTheme";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachment,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "../../lib/attachmentUploadQueue";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { ComposerBanner } from "../chat/ComposerBanner";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { ReadAloudBar } from "../chat/ReadAloudBar";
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
  readonly inputRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly lead: OpenBotBot | undefined;
  readonly directTo?: string;
  readonly decisionRoutingEnabled?: boolean | undefined;
  readonly workingCount?: number | undefined;
  readonly reply: OpenBotChannelMessage | null;
  readonly onSend: (
    text: string,
    attachments: ReadonlyArray<ChatAttachment>,
    dictated: boolean,
  ) => Promise<boolean>;
}) {
  const gt = useGT();
  const { inputRef, draftKey } = props;
  const label = props.directTo ? gt`Message ${{ name: props.directTo }}` : gt`Message the channel`;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { body, files: staged } = useChannelDraft(draftKey);
  const { text } = body;
  const [sending, setSending] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const listId = useId();
  const speech = useTextFieldSpeech({
    environmentId: props.environmentId,
    ownerKey: JSON.stringify(["openbot-channel", draftKey]),
    text,
    textareaRef: inputRef,
    onTextChange: (value) =>
      updateChannelDraft(draftKey, (current) => ({
        body: editOpenBotMentionDraft(current.body, value),
        dictated: true,
      })),
    disabled: sending,
  });
  const recording = speech.state.phase === "recording";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- OpenBot stops a reply being read aloud when the user dictates again
  useEffect(() => {
    if (recording) readAloudController.stop();
  }, [recording]);
  const canSend =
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
    // Dictation may have written into the draft since this render.
    const draft = readChannelDraft(draftKey);
    if (sending || (draft.body.text.trim().length === 0 && draft.files.length === 0)) return;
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
    const serializedText = serializeOpenBotMentionDraft(draft.body).trim();
    const dictated = draft.dictated === true;
    const outgoingIds = new Set(outgoing.map((attachment) => attachment.id));
    // Clear the composer immediately so optimistic messages feel instant while the server routes.
    // Keep staged uploads alive until send succeeds so the server can claim them and failures restore intact.
    updateChannelDraft(draftKey, (current) => ({
      body: current.body == draft.body ? emptyOpenBotMentionDraft : current.body,
      replyId: current.replyId == draft.replyId ? null : current.replyId,
      files: current.files.filter((candidate) => !outgoingIds.has(candidate.id)),
    }));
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
        files: [
          ...outgoing,
          ...current.files.filter((candidate) => !outgoingIds.has(candidate.id)),
        ],
      }));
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
  const quickMention = (member: OpenBotBot | null) => {
    const next = appendOpenBotMention(body, member);
    if (next !== body) {
      updateChannelDraft(draftKey, () => ({ body: next }));
      setCaret(next.text.length);
    }
    requestAnimationFrame(() => {
      const textarea = inputRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(next.text.length, next.text.length);
    });
  };
  const showQuickMentionBar = !props.directTo && props.members.length > 0;
  const channelId = props.directTo ? null : channelIdFromDraftKey(draftKey, props.environmentId);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-4 [--chat-composer-drawer-inset:1.375rem]">
      <ComposerBanner.Dock>
        <ComposerBanner.Column>
          <ReadAloudBar />
        </ComposerBanner.Column>
      </ComposerBanner.Dock>
      {showQuickMentionBar ? (
        <div
          role="group"
          aria-label={gt`Quick mention members`}
          className="mb-1.5 flex items-center gap-1.5 overflow-x-auto pb-0.5"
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
              onClick={() => quickMention(member)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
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
              onClick={() => quickMention(null)}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
            >
              <UsersIcon aria-hidden className="size-3" />
              <span>@everyone</span>
            </button>
          ) : null}
        </div>
      ) : null}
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
        <StagedAttachmentList
          attachments={staged}
          disabled={sending}
          onRemove={detach}
          className="px-3 pt-3"
        />
        <textarea
          ref={inputRef}
          aria-label={label}
          placeholder={props.lead ? gt`Message ${{ name: props.lead.name }}, or @ a member` : label}
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-activedescendant={options.length > 0 ? `${listId}-${highlighted}` : undefined}
          aria-autocomplete="list"
          className="field-sizing-content max-h-60 min-h-11 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm outline-none placeholder:text-muted-foreground/72"
          rows={1}
          readOnly={speech.freezesEditor}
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
            if (!event.repeat) speech.submitAfterDictation(() => void send());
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
          {!props.directTo && (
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
          <TextFieldSpeechControls speech={speech} disabled={sending} />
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
    <div className="mt-1.5 flex items-center justify-between gap-3 px-1 text-xs text-muted-foreground">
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

/** Picked files waiting to send, each with its upload state and a remove button. */
export function StagedAttachmentList(props: {
  readonly attachments: ReadonlyArray<StagedAttachment>;
  readonly disabled: boolean;
  readonly onRemove: (attachment: StagedAttachment) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { resolvedTheme } = useTheme();
  const uploads = useAttachmentUploadStore((store) => store.uploadsByImageId);
  if (props.attachments.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-2", props.className)} aria-label={gt`Attached files`}>
      {props.attachments.map((attachment) => {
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
                <PierreEntryIcon pathValue={attachment.name} kind="file" theme={resolvedTheme} />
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
  );
}
