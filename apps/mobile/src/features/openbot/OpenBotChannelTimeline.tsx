import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  ChatAttachmentId,
  MessageId,
  ThreadId,
  isOwnOpenBotMessage,
  type AssistantCitation,
  type ChatAttachment,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelDecisionRoute,
  type OpenBotChannelMessage,
  type OpenBotChannelRoutineRunStatus,
} from "@t3tools/contracts";
import { createAssistantTextSelector } from "@t3tools/shared/assistantCitations";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import {
  formatHandoffMarkdown,
  isLongChannelMessage,
  type ChannelRow,
} from "@t3tools/shared/openbotChannelPresentation";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { T, useGT, Var } from "gt-react-native";
import { Fragment, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { ReadAloudButton } from "../read-aloud/ReadAloudButton";
import { MessageAttachmentList } from "../threads/ThreadFeed";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { hueName, lookOf, MemberAvatar } from "./OpenBotAvatars";

export interface ChannelTimelineActions {
  readonly onReply: (entry: OpenBotChannelMessage) => void;
  readonly onCite?: (entry: OpenBotChannelMessage, citation: AssistantCitation) => void;
  readonly onDelete: (entry: OpenBotChannelMessage) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onJumpToMessage?: (messageId: string) => void;
}

/** One id per channel message, scoped to its environment as the thread feed's ids are. */
export const channelMessageReadAloudId = (
  environmentId: EnvironmentId,
  entry: Pick<OpenBotChannelMessage, "channelId" | "id">,
) => `${environmentId}:openbot-channel:${entry.channelId}:${entry.id}`;

export function useRunStatusLabel() {
  const gt = useGT();
  return (status: OpenBotChannelRoutineRunStatus) => {
    switch (status) {
      case "queued":
        return gt`Queued`;
      case "running":
        return gt`Running`;
      case "needs-attention":
        return gt`Needs attention`;
      case "succeeded":
        return gt`Succeeded`;
      case "failed":
        return gt`Failed`;
      case "interrupted":
        return gt`Interrupted`;
      case "cancelled":
        return gt`Cancelled`;
    }
  };
}

export function ChannelTimeline(props: {
  readonly environmentId: EnvironmentId;
  readonly rows: ReadonlyArray<ChannelRow>;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly waits: ReadonlyMap<string, ReactNode[]>;
  readonly decisionRoutes?: Readonly<Record<string, OpenBotChannelDecisionRoute>> | undefined;
  readonly unreadFromId: string | null;
  readonly highlightedMessageId?: string | null;
  readonly archived: boolean;
  readonly onRowLayout?: (key: string, y: number) => void;
  readonly actions: ChannelTimelineActions;
}) {
  const { rows, bots } = props;
  const canAdmin = useEnvironmentScope(props.environmentId, AuthAccessWriteScope);
  const statusLabel = useRunStatusLabel();
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;
  return (
    <View className="gap-1">
      {rows.map((row) => (
        <View
          key={row.key}
          className={cn(
            row.key === props.highlightedMessageId && "-mx-2 rounded-2xl bg-primary/15 px-2 py-1",
          )}
          onLayout={
            props.onRowLayout
              ? ({ nativeEvent }) => props.onRowLayout?.(row.key, nativeEvent.layout.y)
              : undefined
          }
        >
          {row.kind !== "day" && row.key === props.unreadFromId ? <UnreadDivider /> : null}
          {row.kind === "day" ? (
            <DaySeparator at={row.at} />
          ) : row.kind === "routing" ? (
            <View className="flex-row flex-wrap items-center justify-center gap-1.5 py-1">
              <Text className="text-xs text-foreground-muted">
                {row.routing.action === "assigned" ? (
                  <T context="a channel request went to this bot">Assigned to</T>
                ) : (
                  <T context="this bot keeps working on the channel request">Continuing with</T>
                )}
              </Text>
              {row.routing.agentIds.map((agentId) => (
                <Fragment key={agentId}>
                  <MemberAvatar
                    environmentId={props.environmentId}
                    bots={bots}
                    id={agentId}
                    name={botName(agentId)}
                    size={16}
                  />
                  <Text className="font-t3-medium text-xs text-foreground">{botName(agentId)}</Text>
                </Fragment>
              ))}
            </View>
          ) : row.kind === "routine" ? (
            <Folded
              label={row.entry.author.name}
              badge={statusLabel(row.status)}
              tone={row.status}
              text={expandChatTagReferences(row.entry.message.text)}
            />
          ) : row.kind === "reset" ? (
            <View className="flex-row items-center gap-3 py-2">
              <View className="h-px flex-1 bg-border" />
              <Text className="text-xs text-foreground-muted">
                <T context="divider: members forgot the messages above">New conversation</T>
              </Text>
              <View className="h-px flex-1 bg-border" />
            </View>
          ) : row.kind === "notice" ? (
            <Text className="self-center px-4 py-1 text-center text-xs text-foreground-muted">
              {row.entry.message.text}
            </Text>
          ) : row.kind === "handoff" ? (
            <Handoff entry={row.entry} hue={lookOf(bots, row.entry.author.id).hue} />
          ) : row.kind === "commentary" ? (
            <Commentary entry={row.entry} hue={lookOf(bots, row.entry.author.id).hue} />
          ) : (
            <MessageRow
              canAdmin={canAdmin}
              environmentId={props.environmentId}
              entry={row.entry}
              continued={row.continued}
              messages={props.messages}
              bots={bots}
              decisionRoute={row.entry.decisionRoute ?? props.decisionRoutes?.[row.entry.id]}
              archived={props.archived}
              actions={props.actions}
            />
          )}
          {props.waits.get(row.key)}
        </View>
      ))}
    </View>
  );
}

function UnreadDivider() {
  return (
    <View className="flex-row items-center gap-3 py-2">
      <View className="h-px flex-1 bg-primary/40" />
      <Text className="font-t3-medium text-xs text-primary-text">
        <T>New messages</T>
      </Text>
      <View className="h-px flex-1 bg-primary/40" />
    </View>
  );
}

function DaySeparator({ at }: { readonly at: string }) {
  const locale = useFormattingLocale();
  const label = new Date(at).toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return (
    <View className="items-center py-3">
      <View className="rounded-full bg-subtle px-2.5 py-0.5">
        <Text className="text-xs text-foreground-muted">{label}</Text>
      </View>
    </View>
  );
}

/** A routine's run, folded to its name and status. */
function Folded(props: {
  readonly label: string;
  readonly badge: string;
  readonly tone: OpenBotChannelRoutineRunStatus;
  readonly text: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={() => setOpen((value) => !value)}
      className="items-center gap-1 self-center px-4 py-1"
    >
      <View className="flex-row items-center gap-2">
        <Text className="font-t3-medium text-xs text-foreground">{props.label}</Text>
        <View
          className={cn(
            "rounded-full px-2 py-0.5",
            props.tone === "succeeded"
              ? "bg-success/15"
              : props.tone === "failed"
                ? "bg-danger/15"
                : props.tone === "needs-attention"
                  ? "bg-warning/15"
                  : "bg-subtle",
          )}
        >
          <Text className="text-[11px] text-foreground-muted">{props.badge}</Text>
        </View>
      </View>
      {open ? <Text className="text-xs text-foreground-muted">{props.text}</Text> : null}
    </Pressable>
  );
}

/** A bot's working notes between replies, folded to one line. */
function Commentary({
  entry,
  hue,
}: {
  readonly entry: OpenBotChannelMessage;
  readonly hue: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={() => setOpen((value) => !value)}
      className="gap-0.5 py-0.5 ps-10"
    >
      <View className="flex-row items-center gap-1">
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={10}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="font-t3-medium text-xs" style={{ color: hueName(hue) }}>
          {entry.author.name}
        </Text>
        {open ? null : (
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {entry.message.text}
          </Text>
        )}
      </View>
      {open ? (
        <Text className="ps-4 text-xs text-foreground-muted">{entry.message.text}</Text>
      ) : null}
    </Pressable>
  );
}

/** A bot's task assignment or handoff note, folded to one line and rendered as Markdown when opened. */
function Handoff({ entry, hue }: { readonly entry: OpenBotChannelMessage; readonly hue: number }) {
  const [open, setOpen] = useState(false);
  const styles = useMarkdownPreviewStyles();
  const openLink = useOpenPullRequest();
  const text = formatHandoffMarkdown(expandChatTagReferences(entry.message.text));
  return (
    <View className="gap-1 py-0.5 ps-10">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        className="flex-row items-center gap-1"
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={10}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="font-t3-medium text-xs" style={{ color: hueName(hue) }}>
          {entry.author.name}
        </Text>
        {open ? null : (
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {openBotQuoteText(text)}
          </Text>
        )}
      </Pressable>
      {open ? (
        <View className="border-l-2 border-border pl-3">
          <SelectableMarkdownText
            markdown={text}
            userMessage={false}
            textStyle={styles.nativeTextStyle}
            preserveSoftBreaks={false}
            onLinkPress={(href) => void openLink(href)}
          />
        </View>
      ) : null}
    </View>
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
  const detail = [route.reason, route.modelLabel].filter(Boolean).join(" · ");
  return (
    <View className="mt-1 max-w-full self-start rounded-full border border-border-subtle bg-subtle px-2.5 py-0.5">
      <Text className="text-xs text-foreground-muted" numberOfLines={2}>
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
        {detail ? ` · ${detail}` : ""}
      </Text>
    </View>
  );
}

function MessageRow(props: {
  readonly canAdmin: boolean;
  readonly environmentId: EnvironmentId;
  readonly entry: OpenBotChannelMessage;
  readonly continued: boolean;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly decisionRoute: OpenBotChannelDecisionRoute | undefined;
  readonly archived: boolean;
  readonly actions: ChannelTimelineActions;
}) {
  const gt = useGT();
  const styles = useMarkdownPreviewStyles();
  const openLink = useOpenPullRequest();
  const formatTime = useMessageTimeFormatter();
  const [expanded, setExpanded] = useState(true);
  const { entry, continued } = props;
  const message = entry.message;
  const own = isOwnOpenBotMessage(entry);
  const text = expandChatTagReferences(message.text);
  const bot = props.bots.find((candidate) => candidate.id === entry.author.id);
  const hue = lookOf(props.bots, entry.author.id).hue;
  const quoted =
    message.replyToMessageId != null
      ? props.messages.find((candidate) => candidate.id == message.replyToMessageId)
      : undefined;
  const streaming = message.status === "streaming";
  const collapsible = entry.author.kind === "agent" && !streaming && isLongChannelMessage(text);
  const collapsed = collapsible && !expanded;
  const readable = entry.author.kind == "agent" && !streaming && message.text.trim().length > 0;
  const citeSelection = (rawSelection: string) => {
    if (props.archived || !props.actions.onCite) return;
    const excerpt = rawSelection.trim();
    if (!excerpt) return;
    if (excerpt.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
      Dialog.alert(
        gt`Quote is too long`,
        gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString() }} characters to cite.`,
      );
      return;
    }
    const index = text.indexOf(excerpt);
    const selector =
      index >= 0
        ? createAssistantTextSelector(text, index, index + excerpt.length)
        : { text: excerpt, start: 0, end: excerpt.length, prefix: "", suffix: "" };
    if (!selector) return;
    props.actions.onCite(entry, {
      version: 1,
      environmentId: props.environmentId,
      threadId: ThreadId.make(`openbot-channel:${entry.channelId}`),
      messageId: MessageId.make(entry.id),
      ...selector,
    });
  };
  const actions = [
    ...(props.archived ? [] : [{ id: "reply", title: gt`Reply`, image: "arrow.uturn.backward" }]),
    ...(!props.archived && text.trim().length > 0 && props.actions.onCite
      ? [{ id: "quote", title: gt`Quote excerpt`, image: "text.quote" }]
      : []),
    ...(text.length > 0 ? [{ id: "copy", title: gt`Copy`, image: "doc.on.doc" }] : []),
    ...(props.archived || streaming || (!own && !props.canAdmin)
      ? []
      : [
          {
            id: "delete",
            title: gt`Delete message`,
            image: "trash",
            attributes: { destructive: true },
          },
        ]),
  ];
  const tools = (
    <View className="flex-row items-center gap-1">
      {readable ? (
        <ReadAloudButton
          id={channelMessageReadAloudId(props.environmentId, entry)}
          text={message.text}
          buttonSize={28}
          iconSize={14}
        />
      ) : null}
      {actions.length > 0 ? (
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={gt`Message actions`}
          actions={actions}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "reply") props.actions.onReply(entry);
            else if (nativeEvent.event === "quote") {
              const snippet = openBotQuoteText(text).slice(0, 240).trim();
              if (snippet) citeSelection(snippet);
            } else if (nativeEvent.event === "copy") copyTextWithHaptic(text);
            else if (nativeEvent.event === "delete") props.actions.onDelete(entry);
          }}
        >
          <View className="size-7 items-center justify-center">
            <SymbolView name="ellipsis" size={14} tintColorClassName="accent-foreground-muted" />
          </View>
        </Menu>
      ) : null}
    </View>
  );
  const status =
    message.status === "failed" ? (
      <Text className="text-xs text-danger-foreground">
        <T context="a channel message did not finish">Failed</T>
      </Text>
    ) : message.status === "interrupted" ? (
      <Text className="text-xs text-foreground-muted">
        <T context="a channel message was cut short">Stopped</T>
      </Text>
    ) : null;
  const quote = quoted ? (
    <Pressable
      accessibilityRole="button"
      onPress={() => props.actions.onJumpToMessage?.(quoted.id)}
      className="mb-1 border-l-2 border-border pl-2 active:opacity-70"
    >
      <Text className="text-xs text-foreground-muted" numberOfLines={2}>
        <Text className="font-t3-medium text-xs text-foreground-muted">{quoted.author.name}</Text>{" "}
        {openBotQuoteText(quoted.message.text)}
      </Text>
    </Pressable>
  ) : message.replyToMessageId != null ? (
    <Pressable
      accessibilityRole="button"
      onPress={() => props.actions.onJumpToMessage?.(message.replyToMessageId!)}
      className="mb-1 border-l-2 border-border pl-2 active:opacity-70"
    >
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        <T>Replying to an earlier message</T>
      </Text>
    </Pressable>
  ) : null;
  const attachments =
    message.attachments && message.attachments.length > 0 ? (
      <View className="w-full max-w-[280px]">
        <MessageAttachmentList
          environmentId={props.environmentId}
          attachments={message.attachments.map((attachment): ChatAttachment => ({
            type: attachment.kind,
            id: ChatAttachmentId.make(attachment.id),
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.size,
          }))}
          onPressPreview={props.actions.onPressPreview}
          onPlaybackStart={() => undefined}
        />
      </View>
    ) : null;
  const markdown = (
    <SelectableMarkdownText
      markdown={text}
      userMessage={own}
      textStyle={styles.nativeTextStyle}
      preserveSoftBreaks={own}
      onLinkPress={(href) => void openLink(href)}
      onCiteText={!props.archived && props.actions.onCite ? citeSelection : undefined}
    />
  );

  if (own) {
    return (
      <View className={cn("items-end gap-1", !continued && "mt-2")}>
        {quote}
        {attachments}
        {message.text.trim().length > 0 ? (
          <View className="max-w-[85%] rounded-2xl bg-primary/15 px-3.5 py-2.5">{markdown}</View>
        ) : null}
        <View className="flex-row items-center gap-2">
          {status}
          {tools}
          <Text className="text-xs tabular-nums text-foreground-muted">
            {formatTime(message.createdAt)}
          </Text>
        </View>
        {props.decisionRoute ? (
          <View className="self-end">
            <DecisionRoutePill route={props.decisionRoute} bots={props.bots} />
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View className={cn("flex-row gap-2.5", !continued && "mt-3")}>
      <View className="w-[30px]">
        {continued ? null : (
          <MemberAvatar
            environmentId={props.environmentId}
            bots={props.bots}
            id={entry.author.id}
            name={entry.author.name}
            size={30}
          />
        )}
      </View>
      <View className="min-w-0 flex-1">
        {continued ? null : (
          <View className="flex-row flex-wrap items-baseline gap-2">
            <Text className="font-t3-semibold text-sm" style={{ color: hueName(hue) }}>
              {entry.author.name}
            </Text>
            {bot && bot.title.length > 0 ? (
              <Text className="text-xs text-foreground-muted">{bot.title}</Text>
            ) : null}
            <Text className="text-xs tabular-nums text-foreground-muted">
              {formatTime(message.createdAt)}
            </Text>
          </View>
        )}
        {quote}
        {text.length > 0 ? (
          <View style={collapsed ? { maxHeight: 260, overflow: "hidden" } : undefined}>
            {markdown}
          </View>
        ) : null}
        {collapsible ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={() => setExpanded((value) => !value)}
            className="mt-1 self-start py-1 active:opacity-70"
          >
            <Text className="font-t3-medium text-xs text-primary-text">
              {expanded ? <T>Show less</T> : <T>Show more</T>}
            </Text>
          </Pressable>
        ) : null}
        {attachments ? <View className="mt-1.5">{attachments}</View> : null}
        {props.decisionRoute ? (
          <DecisionRoutePill route={props.decisionRoute} bots={props.bots} />
        ) : null}
        <View className="min-h-7 flex-row items-center gap-2">
          {status}
          {tools}
        </View>
      </View>
    </View>
  );
}
