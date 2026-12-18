import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  type ContextMenuItem,
  type EnvironmentId,
  isOwnOpenBotMessage,
  type OpenBotBot,
  type OpenBotChannelDecisionRoute,
  type OpenBotChannelMessage,
} from "@t3tools/contracts";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { T, useGT, useLocale, Var } from "gt-react";
import { ChevronRightIcon, CornerUpLeftIcon, RouteIcon, Trash2Icon } from "lucide-react";
import { Fragment, useState, type MouseEvent, type ReactNode } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { formatShortTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import {
  focusCitationTargetIfIdle,
  scrollCitationTargetIntoView,
} from "../chat/AssistantCitationSource";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { ReadAloudButton } from "../chat/ReadAloudButton";
import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import { Badge } from "../ui/badge";
import { runStatusVariant, useRunStatusLabel } from "./ChannelRoutines";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ChannelAttachments } from "./ChannelAttachments";
import { botLook, MemberAvatar } from "./ChannelAvatar";
import { channelCitationThreadId, channelMessageCopyText } from "./channelCitations";
import { ChannelQuote } from "./ChannelQuote";
import {
  type ChannelRow,
  channelReadAloudId,
  formatHandoffMarkdown,
  isLongChannelMessage,
  memberHue,
} from "@t3tools/shared/openbotChannelPresentation";

export interface ChannelTimelineActions {
  readonly onReply: (entry: OpenBotChannelMessage) => void;
  readonly onDelete: (entry: OpenBotChannelMessage) => void;
  readonly onJumpToMessage?: (messageId: string, fromMessageId?: string) => void;
}

const nameTint = (id: string, hue?: number | null) => ({
  color: `oklch(0.55 0.14 ${hue ?? memberHue(id)})`,
});

export function ChannelTimeline(props: {
  readonly environmentId: EnvironmentId;
  readonly rows: ReadonlyArray<ChannelRow>;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly waits: ReadonlyMap<string, ReactNode[]>;
  readonly unreadFromId: string | null;
  readonly archived: boolean;
  readonly decisionRoutes?: Readonly<Record<string, OpenBotChannelDecisionRoute>> | undefined;
  readonly pendingDecisionIds?: ReadonlySet<string> | undefined;
  readonly pendingSendingIds?: ReadonlySet<string> | undefined;
  readonly expandedMessageIds?: ReadonlySet<string> | undefined;
  readonly searchMatchIds?: ReadonlySet<string> | undefined;
  readonly activeSearchMatchId?: string | null | undefined;
  readonly onCollapseMessage?: ((messageId: string) => void) | undefined;
  readonly actions: ChannelTimelineActions;
}) {
  const { rows, bots } = props;
  const canAdmin = useEnvironmentScope(props.environmentId, AuthAccessWriteScope);
  const canSend = useAtomValue(
    serverEnvironment.sendOpenBotChannelMessage.permissionAtom(props.environmentId),
  );
  const canDeleteMessage = useAtomValue(
    serverEnvironment.deleteOpenBotChannelMessage.permissionAtom(props.environmentId),
  );
  const { open: openBotDm } = useBotDirectMessages();
  const statusLabel = useRunStatusLabel();
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;
  return (
    <ol className="mx-auto flex w-full max-w-3xl flex-col gap-1 px-4 py-4">
      {rows.map((row) => {
        const isActiveSearchMatch = props.activeSearchMatchId === row.key;
        const isSearchMatch = isActiveSearchMatch || props.searchMatchIds?.has(row.key) === true;
        return (
          <li
            key={row.key}
            id={`channel-row-${row.key}`}
            tabIndex={-1}
            data-search-match={isActiveSearchMatch ? "active" : isSearchMatch ? "match" : undefined}
            className={cn(
              "-mx-2 rounded-xl px-2 outline-none transition-colors",
              isActiveSearchMatch
                ? "bg-primary/10 ring-1 ring-primary/50"
                : isSearchMatch
                  ? "bg-primary/5"
                  : undefined,
            )}
          >
            {row.kind !== "day" && row.key === props.unreadFromId ? <UnreadDivider /> : null}
            {row.kind === "day" ? (
              <DaySeparator at={row.at} />
            ) : row.kind === "routing" ? (
              <p className="flex items-center justify-center gap-1.5 py-1 text-xs text-muted-foreground">
                {row.routing.action === "assigned" ? (
                  <T context="a channel request went to this bot">Assigned to</T>
                ) : (
                  <T context="this bot keeps working on the channel request">Continuing with</T>
                )}
                {row.routing.agentIds.map((agentId) => (
                  <Fragment key={agentId}>
                    <MemberAvatar
                      id={agentId}
                      name={botName(agentId)}
                      {...botLook(props.environmentId, bots, agentId)}
                      className="size-4 text-3xs"
                    />
                    <span className="font-medium text-foreground">{botName(agentId)}</span>
                  </Fragment>
                ))}
              </p>
            ) : row.kind == "routine" ? (
              <details className="mx-auto w-fit max-w-full py-1 text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  <span className="me-2 font-medium text-foreground">{row.entry.author.name}</span>
                  <Badge size="sm" variant={runStatusVariant(row.status)}>
                    {statusLabel(row.status)}
                  </Badge>
                </summary>
                <p className="mt-1 whitespace-pre-wrap">
                  {expandChatTagReferences(row.entry.message.text)}
                </p>
              </details>
            ) : row.kind === "reset" ? (
              <div className="flex items-center gap-3 py-2 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                <T context="divider: members forgot the messages above">New conversation</T>
                <span className="h-px flex-1 bg-border" />
              </div>
            ) : row.kind === "notice" ? (
              <p
                dir="auto"
                className="mx-auto max-w-xl py-1 text-center text-xs whitespace-pre-wrap text-muted-foreground"
              >
                {row.entry.message.text}
              </p>
            ) : row.kind === "handoff" ? (
              <Handoff
                environmentId={props.environmentId}
                entry={row.entry}
                bot={bots.find((bot) => bot.id === row.entry.author.id)}
              />
            ) : row.kind === "commentary" ? (
              <Commentary
                entry={row.entry}
                hue={bots.find((bot) => bot.id === row.entry.author.id)?.avatarHue}
              />
            ) : (
              <MessageRow
                canAdmin={canAdmin}
                canSend={canSend}
                canDeleteMessage={canDeleteMessage}
                environmentId={props.environmentId}
                entry={row.entry}
                continued={row.continued}
                messages={props.messages}
                bots={bots}
                archived={props.archived}
                decisionRoute={row.entry.decisionRoute ?? props.decisionRoutes?.[row.entry.id]}
                pendingDecision={props.pendingDecisionIds?.has(row.entry.id) === true}
                pendingSending={props.pendingSendingIds?.has(row.entry.id) === true}
                forceExpanded={props.expandedMessageIds?.has(row.entry.id) === true}
                onCollapseForced={
                  props.onCollapseMessage
                    ? () => props.onCollapseMessage?.(row.entry.id)
                    : undefined
                }
                onOpenBotDm={(targetBot) => void openBotDm(props.environmentId, targetBot)}
                actions={props.actions}
              />
            )}
            {props.waits.get(row.key)}
          </li>
        );
      })}
    </ol>
  );
}

function UnreadDivider() {
  return (
    <div
      id="channel-unread-divider"
      className="flex items-center gap-3 py-2 text-xs font-medium text-primary"
    >
      <span className="h-px flex-1 bg-primary/40" />
      <T>New messages</T>
      <span className="h-px flex-1 bg-primary/40" />
    </div>
  );
}

function DaySeparator({ at }: { readonly at: string }) {
  const locale = useLocale();
  const label = new Date(at).toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return (
    <div className="flex justify-center py-3">
      <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
        {label}
      </span>
    </div>
  );
}

/** A bot's working notes between replies, folded to one line. */
function Commentary({
  entry,
  hue,
}: {
  readonly entry: OpenBotChannelMessage;
  readonly hue: number | null | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="-mt-1 ps-6">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-full items-center gap-1 rounded-md py-0.5 text-start text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")}
        />
        <span className="font-medium" style={nameTint(entry.author.id, hue)}>
          {entry.author.name}
        </span>
        {open ? null : <span className="min-w-0 truncate">{entry.message.text}</span>}
      </button>
      {open ? (
        <p dir="auto" className="ps-4 text-xs whitespace-pre-wrap text-muted-foreground">
          {entry.message.text}
        </p>
      ) : null}
    </div>
  );
}

/** A bot's task assignment or handoff note, folded to one line and rendered as Markdown when opened. */
function Handoff({
  environmentId,
  entry,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry: OpenBotChannelMessage;
  readonly bot: OpenBotBot | undefined;
}) {
  const [open, setOpen] = useState(false);
  const markdown = formatHandoffMarkdown(expandChatTagReferences(entry.message.text));
  const summary = openBotQuoteText(markdown);
  return (
    <div className="py-0.5 ps-6" data-channel-handoff="true">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-full items-center gap-1 rounded-md py-0.5 text-start text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")}
        />
        <span className="shrink-0 font-medium" style={nameTint(entry.author.id, bot?.avatarHue)}>
          {entry.author.name}
        </span>
        {open ? null : <span className="min-w-0 truncate">{summary}</span>}
      </button>
      {open ? (
        <div
          className="mt-1 ms-2 border-s-2 border-border/60 ps-3 text-xs text-muted-foreground"
          data-assistant-citation-source={entry.id}
          data-assistant-citation-environment={environmentId}
          data-assistant-citation-thread={channelCitationThreadId(entry.channelId)}
        >
          <ChatMarkdown
            text={markdown}
            cwd={bot?.workspacePath}
            environmentId={environmentId}
            className="text-xs"
          />
        </div>
      ) : null}
    </div>
  );
}

function DecisionRoutePill({
  route,
  bots,
}: {
  readonly route: OpenBotChannelDecisionRoute;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const names =
    route.targetBotNames.length > 0
      ? route.targetBotNames
      : route.targetBotIds.map((id) => bots.find((bot) => bot.id === id)?.name ?? id);
  if (names.length === 0) return null;
  const targets = names.join(", ");
  const confidence = Math.round(Math.min(100, Math.max(0, route.confidence)));
  const tooltip = [route.reason, route.modelLabel].filter(Boolean).join(" · ") || undefined;
  const pill = (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-border/60 bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground">
      <RouteIcon aria-hidden className="size-3 shrink-0 text-primary" />
      <span className="truncate">
        {route.mode === "fallback" ? (
          <T>
            Fallback route · <Var>{targets}</Var>
          </T>
        ) : (
          <T>
            Dispatched by decision model · <Var>{targets}</Var> (<Var>{confidence}</Var>%
            confidence)
          </T>
        )}
      </span>
    </span>
  );
  if (!tooltip) return pill;
  return (
    <SharedTooltipTrigger render={<span className="inline-flex max-w-full" />} label={tooltip}>
      {pill}
    </SharedTooltipTrigger>
  );
}

function MessageRow(props: {
  readonly canAdmin: boolean;
  readonly canSend: boolean;
  readonly canDeleteMessage: boolean;
  readonly environmentId: EnvironmentId;
  readonly entry: OpenBotChannelMessage;
  readonly continued: boolean;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly archived: boolean;
  readonly decisionRoute: OpenBotChannelDecisionRoute | undefined;
  readonly pendingDecision: boolean;
  readonly pendingSending: boolean;
  readonly forceExpanded?: boolean | undefined;
  readonly onCollapseForced?: (() => void) | undefined;
  readonly onOpenBotDm: (bot: OpenBotBot) => void;
  readonly actions: ChannelTimelineActions;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Copied` }),
  });
  const [expanded, setExpanded] = useState(false);
  const { entry, continued } = props;
  const message = entry.message;
  const own = isOwnOpenBotMessage(entry);
  const isPending = props.pendingDecision || props.pendingSending;
  const text = expandChatTagReferences(message.text);
  const copyText = channelMessageCopyText(message.text);
  const bot = props.bots.find((candidate) => candidate.id === entry.author.id);
  const quoted =
    message.replyToMessageId != null
      ? props.messages.find((candidate) => candidate.id == message.replyToMessageId)
      : undefined;
  const time = formatShortTimestamp(message.createdAt, timestampFormat);
  const streaming = message.status === "streaming";
  const collapsible = entry.author.kind === "agent" && !streaming && isLongChannelMessage(text);
  const isExpanded = expanded || props.forceExpanded === true;
  const collapsed = collapsible && !isExpanded;
  const canReply = !props.archived && props.canSend;
  const canDelete =
    !props.archived && !streaming && (own || props.canAdmin) && props.canDeleteMessage;
  const canJumpToBotDm = entry.author.kind === "agent" && bot !== undefined;

  const showMessageContextMenu = async (event: MouseEvent) => {
    if (event.defaultPrevented || isPending) return;
    const api = readLocalApi();
    if (!api) return;
    const items: ContextMenuItem<"reply" | "copy" | "open-dm" | "delete">[] = [];
    if (canReply) {
      items.push({ id: "reply", label: gt`Reply`, icon: "message-square-plus" });
    }
    if (copyText.length > 0) {
      items.push({ id: "copy", label: gt`Copy text`, icon: "copy" });
    }
    if (canJumpToBotDm) {
      items.push({
        id: "open-dm",
        label: gt`Jump to ${{ name: bot.name }} DM`,
        icon: "message-square",
      });
    }
    if (canDelete) {
      items.push({
        id: "delete",
        label: gt`Delete message`,
        icon: "trash",
        destructive: true,
        separatorBefore: items.length > 0,
      });
    }
    if (items.length === 0) return;
    event.preventDefault();
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        items,
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure" || clicked.value === null) return;
    switch (clicked.value) {
      case "reply":
        props.actions.onReply(entry);
        return;
      case "copy":
        copyToClipboard(copyText);
        return;
      case "open-dm":
        if (bot) props.onOpenBotDm(bot);
        return;
      case "delete":
        props.actions.onDelete(entry);
        return;
    }
  };

  const tools = isPending ? null : (
    <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
      {canReply ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Reply`}
          onClick={() => props.actions.onReply(entry)}
        >
          <CornerUpLeftIcon aria-hidden />
        </Button>
      ) : null}
      {entry.author.kind == "agent" && !streaming && message.text.trim().length > 0 ? (
        <ReadAloudButton id={channelReadAloudId(entry)} text={message.text} />
      ) : null}
      {copyText.length > 0 ? (
        <MessageCopyButton text={copyText} size="icon-xs" variant="ghost" />
      ) : null}
      {canDelete ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Delete message`}
          onClick={() => props.actions.onDelete(entry)}
        >
          <Trash2Icon aria-hidden />
        </Button>
      ) : null}
    </div>
  );
  const status =
    message.status === "failed" ? (
      <span className="text-xs text-destructive">
        <T context="a channel message did not finish">Failed</T>
      </span>
    ) : message.status === "interrupted" ? (
      <span className="text-xs text-muted-foreground">
        <T context="a channel message was cut short">Stopped</T>
      </span>
    ) : null;
  const quote = quoted ? (
    <button
      type="button"
      className="mb-1 max-w-full border-s-2 border-border ps-2 text-start text-xs text-muted-foreground hover:border-primary"
      onClick={() => {
        if (props.actions.onJumpToMessage) {
          props.actions.onJumpToMessage(quoted.id, entry.id);
          return;
        }
        const target = document.getElementById(`channel-row-${quoted.id}`);
        if (!target) return;
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        scrollCitationTargetIntoView({ target, reducedMotion });
        focusCitationTargetIfIdle(target);
      }}
    >
      <span className="font-medium">{quoted.author.name}</span>{" "}
      <span className="line-clamp-2">
        <ChannelQuote text={quoted.message.text} />
      </span>
    </button>
  ) : null;
  const attachments =
    message.attachments && message.attachments.length > 0 ? (
      <ChannelAttachments environmentId={props.environmentId} attachments={message.attachments} />
    ) : null;

  if (own) {
    return (
      <div
        className={cn("group/message flex flex-col items-end gap-1", !continued && "mt-2")}
        onContextMenu={(event) => void showMessageContextMenu(event)}
      >
        {quote}
        {attachments}
        {message.text.trim().length > 0 ? (
          <div
            className="max-w-[80%] min-w-0 rounded-2xl bg-message px-4 py-2.5 text-message-foreground"
            data-assistant-citation-source={entry.id}
            data-assistant-citation-environment={props.environmentId}
            data-assistant-citation-thread={channelCitationThreadId(entry.channelId)}
          >
            <ChatMarkdown
              text={text}
              cwd={undefined}
              environmentId={props.environmentId}
              className="text-message-foreground user-message-markdown"
              lineBreaks
              parseRawHtml={false}
            />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 pe-1 text-xs text-muted-foreground tabular-nums">
          {status}
          {tools}
          {props.pendingDecision ? (
            <span
              role="status"
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/60 bg-muted/50 px-2.5 py-0.5 text-xs text-muted-foreground"
            >
              <Spinner className="size-3 shrink-0" />
              <span className="truncate">
                <T>Routing with decision model…</T>
              </span>
            </span>
          ) : props.pendingSending ? (
            <span
              role="status"
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/60 bg-muted/50 px-2.5 py-0.5 text-xs text-muted-foreground"
            >
              <Spinner className="size-3 shrink-0" />
              <span className="truncate">
                <T>Sending…</T>
              </span>
            </span>
          ) : props.decisionRoute ? (
            <DecisionRoutePill route={props.decisionRoute} bots={props.bots} />
          ) : null}
          <time dateTime={message.createdAt}>{time}</time>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("group/message flex gap-2.5", !continued && "mt-3")}
      onContextMenu={(event) => void showMessageContextMenu(event)}
    >
      <div className="w-7.5 shrink-0">
        {continued ? null : canJumpToBotDm ? (
          <button
            type="button"
            aria-label={gt`Open direct messages with ${{ name: bot.name }}`}
            onClick={() => props.onOpenBotDm(bot)}
            className="block cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <MemberAvatar
              id={entry.author.id}
              name={entry.author.name}
              {...botLook(props.environmentId, props.bots, entry.author.id)}
              className="size-7.5 text-sm"
            />
          </button>
        ) : (
          <MemberAvatar
            id={entry.author.id}
            name={entry.author.name}
            {...botLook(props.environmentId, props.bots, entry.author.id)}
            className="size-7.5 text-sm"
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {continued ? null : (
          <div className="flex items-baseline gap-2">
            {canJumpToBotDm ? (
              <button
                type="button"
                onClick={() => props.onOpenBotDm(bot)}
                className="cursor-pointer rounded-sm text-sm font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                style={nameTint(entry.author.id, bot.avatarHue)}
              >
                {entry.author.name}
              </button>
            ) : (
              <span
                className="text-sm font-semibold"
                style={nameTint(entry.author.id, bot?.avatarHue)}
              >
                {entry.author.name}
              </span>
            )}
            {bot && bot.title.length > 0 ? (
              <span className="text-xs text-muted-foreground">{bot.title}</span>
            ) : null}
            <time dateTime={message.createdAt} className="text-xs text-muted-foreground">
              {time}
            </time>
          </div>
        )}
        {quote}
        {props.decisionRoute ? (
          <div className="mt-0.5 mb-1">
            <DecisionRoutePill route={props.decisionRoute} bots={props.bots} />
          </div>
        ) : null}
        <div className={cn(collapsed && "relative max-h-72 overflow-hidden")}>
          <div
            data-assistant-citation-source={entry.id}
            data-assistant-citation-environment={props.environmentId}
            data-assistant-citation-thread={channelCitationThreadId(entry.channelId)}
          >
            <ChatMarkdown
              text={text}
              cwd={bot?.workspacePath}
              environmentId={props.environmentId}
              isStreaming={streaming}
              streamingId={message.id}
            />
          </div>
          {collapsed ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-background to-transparent"
            />
          ) : null}
        </div>
        {collapsible ? (
          <div className="mt-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-expanded={isExpanded}
              onClick={() => {
                if (isExpanded) {
                  setExpanded(false);
                  if (props.forceExpanded) props.onCollapseForced?.();
                } else {
                  setExpanded(true);
                }
              }}
            >
              {isExpanded ? <T>Show less</T> : <T>Show more</T>}
            </Button>
          </div>
        ) : null}
        {attachments ? <div className="mt-1.5 w-fit">{attachments}</div> : null}
        <div className="flex min-h-6 items-center gap-2">
          {status}
          {tools}
        </div>
      </div>
    </div>
  );
}
