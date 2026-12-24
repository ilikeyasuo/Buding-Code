import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { MessageId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  isOwnOpenBotMessage,
  type OpenBotChannelDecisionRoute,
  type OpenBotChannelMessage,
  type OpenBotChannelRoutineRunStatus,
} from "@t3tools/contracts/openbotChannels";
import { createAssistantTextSelector } from "@t3tools/shared/assistantCitations";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { channelMessageCopyText } from "@t3tools/shared/openbotChannelCitations";
import {
  formatHandoffMarkdown,
  isLongChannelMessage,
  type ChannelRouting,
  type ChannelRow,
} from "@t3tools/shared/openbotChannelPresentation";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { Plural, T, useGT, useMessages, Var } from "gt-react-native";
import { createContext, Fragment, memo, use, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { collectMobileAssistantTextSelectors } from "../../lib/assistantCitationSelection";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useStableCallback } from "../../lib/useStableCallback";
import { parseOpenBotMessageCards } from "@t3tools/shared/openbotChatCards";
import { OpenBotChatCardList } from "./OpenBotChatCards";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import type { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { ReadAloudButton } from "../read-aloud/ReadAloudButton";
import { MessageAttachmentList } from "../threads/ThreadFeed";
import { hueName, lookOf, MemberAvatar } from "./OpenBotAvatars";
import { CHANNEL_QUICK_REACTIONS, resolveMessageReactionChips } from "./openbotChannelMarks";

type MarkdownNativeTextStyle = ReturnType<typeof useMarkdownPreviewStyles>["nativeTextStyle"];

export interface ChannelTimelineActions {
  readonly onReply: (entry: OpenBotChannelMessage) => void;
  readonly onCite?: (entry: OpenBotChannelMessage, citation: AssistantCitation) => void;
  readonly onDelete: (entry: OpenBotChannelMessage) => void;
  readonly onTogglePin?: (entry: OpenBotChannelMessage) => void;
  readonly pinnedIds?: ReadonlySet<string>;
  readonly onToggleReaction?: (entry: OpenBotChannelMessage, emoji: string) => void;
  readonly reactionsByMessage?:
    | Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>>
    | undefined;
  readonly serverViewerReactions?: Readonly<Record<string, string>> | undefined;
  readonly viewerReactions?: Readonly<Record<string, string>> | undefined;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onJumpToMessage?: (messageId: string) => void;
}

export interface ChannelTimelineContextValue {
  readonly environmentId: EnvironmentId;
  readonly canAdmin: boolean;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly archived: boolean;
  readonly actions: ChannelTimelineActions;
  readonly markdownTextStyle: MarkdownNativeTextStyle;
  readonly formatTime: (iso: string) => string;
  readonly onOpenLink: (href: string) => void;
  readonly onSendCardReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
  readonly windowsDrivePaths: boolean | undefined;
}

const EMPTY_MESSAGES_BY_ID: ReadonlyMap<string, OpenBotChannelMessage> = new Map();

export const ChannelTimelineContext = createContext<ChannelTimelineContextValue | null>(null);
export const ChannelMessagesContext =
  createContext<ReadonlyMap<string, OpenBotChannelMessage>>(EMPTY_MESSAGES_BY_ID);

/** One id per channel message, scoped to its environment as the thread feed's ids are. */
const channelMessageReadAloudId = (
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

function decisionRoutesEqual(
  a: OpenBotChannelDecisionRoute | undefined,
  b: OpenBotChannelDecisionRoute | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.mode === b.mode &&
    a.confidence === b.confidence &&
    a.reason === b.reason &&
    a.modelLabel === b.modelLabel &&
    a.targetBotIds.length === b.targetBotIds.length &&
    a.targetBotIds.every((id, index) => id === b.targetBotIds[index]) &&
    a.targetBotNames.length === b.targetBotNames.length &&
    a.targetBotNames.every((name, index) => name === b.targetBotNames[index])
  );
}

function channelMessagesEqual(a: OpenBotChannelMessage, b: OpenBotChannelMessage): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.sequence !== b.sequence ||
    a.author.id !== b.author.id ||
    a.author.name !== b.author.name ||
    a.author.kind !== b.author.kind ||
    a.message.text !== b.message.text ||
    a.message.status !== b.message.status ||
    a.message.createdAt !== b.message.createdAt ||
    a.message.replyToMessageId !== b.message.replyToMessageId ||
    a.message.itemType !== b.message.itemType ||
    !decisionRoutesEqual(a.decisionRoute, b.decisionRoute)
  ) {
    return false;
  }
  const aAttachments = a.message.attachments;
  const bAttachments = b.message.attachments;
  if (aAttachments !== bAttachments) {
    if ((aAttachments?.length ?? 0) !== (bAttachments?.length ?? 0)) return false;
    if (aAttachments && bAttachments) {
      for (let index = 0; index < aAttachments.length; index += 1) {
        if (aAttachments[index]?.id !== bAttachments[index]?.id) return false;
      }
    }
  }
  return true;
}

type RoutineChannelRow = Extract<ChannelRow, { readonly kind: "routine" }>;

export type DisplayChannelRow =
  | ChannelRow
  | {
      readonly kind: "routine-group";
      readonly key: string;
      readonly items: ReadonlyArray<RoutineChannelRow>;
    };

export function foldConsecutiveRoutineRuns(
  rows: ReadonlyArray<ChannelRow>,
  unreadFromId: string | null,
): ReadonlyArray<DisplayChannelRow> {
  const result: DisplayChannelRow[] = [];
  let batch: RoutineChannelRow[] = [];

  const flush = () => {
    if (batch.length === 0) return;
    if (batch.length === 1) {
      result.push(batch[0]!);
    } else {
      result.push({
        kind: "routine-group",
        key: `routine-group:${batch[0]!.key}`,
        items: batch,
      });
    }
    batch = [];
  };

  for (const row of rows) {
    if (row.kind === "routine" && row.key !== unreadFromId) {
      batch.push(row);
    } else {
      flush();
      result.push(row);
    }
  }
  flush();
  return result;
}

export function channelRowsEqual(prev: DisplayChannelRow, next: DisplayChannelRow): boolean {
  if (prev === next) return true;
  if (prev.kind !== next.kind || prev.key !== next.key) return false;
  switch (prev.kind) {
    case "day":
      return prev.at === (next as typeof prev).at;
    case "routing": {
      const candidate = next as typeof prev;
      return (
        prev.routing.action === candidate.routing.action &&
        prev.routing.agentIds.length === candidate.routing.agentIds.length &&
        prev.routing.agentIds.every((id, index) => id === candidate.routing.agentIds[index])
      );
    }
    case "routine": {
      const candidate = next as typeof prev;
      return prev.status === candidate.status && channelMessagesEqual(prev.entry, candidate.entry);
    }
    case "routine-group": {
      const candidate = next as typeof prev;
      return (
        prev.items.length === candidate.items.length &&
        prev.items.every(
          (item, index) =>
            item.key === candidate.items[index]!.key &&
            item.status === candidate.items[index]!.status &&
            channelMessagesEqual(item.entry, candidate.items[index]!.entry),
        )
      );
    }
    case "message": {
      const candidate = next as typeof prev;
      return (
        prev.continued === candidate.continued && channelMessagesEqual(prev.entry, candidate.entry)
      );
    }
    case "notice":
    case "handoff":
    case "reset":
    case "commentary":
      return channelMessagesEqual(prev.entry, (next as typeof prev).entry);
  }
}

export interface ChannelTimelineRowProps {
  readonly row: DisplayChannelRow;
  readonly showUnread: boolean;
  readonly highlighted: boolean;
  readonly searchMatch?: "active" | "match" | undefined;
  readonly decisionRoute?: OpenBotChannelDecisionRoute | undefined;
  readonly waitNodes?: ReadonlyArray<ReactNode> | undefined;
}

function areChannelTimelineRowPropsEqual(
  prev: ChannelTimelineRowProps,
  next: ChannelTimelineRowProps,
): boolean {
  return (
    prev.showUnread === next.showUnread &&
    prev.highlighted === next.highlighted &&
    prev.searchMatch === next.searchMatch &&
    prev.waitNodes === next.waitNodes &&
    decisionRoutesEqual(prev.decisionRoute, next.decisionRoute) &&
    channelRowsEqual(prev.row, next.row)
  );
}

export const ChannelTimelineRow = memo(function ChannelTimelineRow(props: ChannelTimelineRowProps) {
  const ctx = use(ChannelTimelineContext);
  if (!ctx) return null;
  const { row, searchMatch } = props;
  return (
    <View className="pb-1">
      <View
        className={cn(
          props.highlighted || searchMatch === "active"
            ? "-mx-2 rounded-2xl border border-primary/50 bg-primary/15 px-2 py-1"
            : searchMatch === "match"
              ? "-mx-2 rounded-2xl bg-primary/8 px-2 py-1"
              : undefined,
        )}
      >
        {row.kind !== "day" && props.showUnread ? <UnreadDivider /> : null}
        {row.kind === "day" ? (
          <DaySeparator at={row.at} />
        ) : row.kind === "routing" ? (
          <RoutingRow environmentId={ctx.environmentId} bots={ctx.bots} routing={row.routing} />
        ) : row.kind === "routine-group" ? (
          <RoutineGroupRow items={row.items} formatTime={ctx.formatTime} />
        ) : row.kind === "routine" ? (
          <RoutineRow entry={row.entry} status={row.status} />
        ) : row.kind === "reset" ? (
          <ResetDivider />
        ) : row.kind === "notice" ? (
          <Text className="self-center px-4 py-1 text-center text-xs text-foreground-muted">
            {row.entry.message.text}
          </Text>
        ) : row.kind === "handoff" ? (
          <Handoff
            entry={row.entry}
            hue={lookOf(ctx.bots, row.entry.author.id).hue}
            markdownTextStyle={ctx.markdownTextStyle}
            onOpenLink={ctx.onOpenLink}
            onJumpToMessage={ctx.actions.onJumpToMessage}
          />
        ) : row.kind === "commentary" ? (
          <Commentary entry={row.entry} hue={lookOf(ctx.bots, row.entry.author.id).hue} />
        ) : (
          <MessageRow
            entry={row.entry}
            continued={row.continued}
            decisionRoute={props.decisionRoute}
            ctx={ctx}
          />
        )}
        {props.waitNodes}
      </View>
    </View>
  );
}, areChannelTimelineRowPropsEqual);

function RoutingRow(props: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly routing: ChannelRouting;
}) {
  const botName = (id: string) => props.bots.find((bot) => bot.id === id)?.name ?? id;
  return (
    <View className="flex-row flex-wrap items-center justify-center gap-1.5 py-1">
      <Text className="text-xs text-foreground-muted">
        {props.routing.action === "assigned" ? (
          <T context="a channel request went to this bot">Assigned to</T>
        ) : (
          <T context="this bot keeps working on the channel request">Continuing with</T>
        )}
      </Text>
      {props.routing.agentIds.map((agentId) => (
        <Fragment key={agentId}>
          <MemberAvatar
            environmentId={props.environmentId}
            bots={props.bots}
            id={agentId}
            name={botName(agentId)}
            size={16}
          />
          <Text className="font-t3-medium text-xs text-foreground">{botName(agentId)}</Text>
        </Fragment>
      ))}
    </View>
  );
}

function RoutineGroupRow(props: {
  readonly items: ReadonlyArray<RoutineChannelRow>;
  readonly formatTime: (iso: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const statusLabel = useRunStatusLabel();
  const latest = props.items[props.items.length - 1]!;
  const failedCount = props.items.filter((item) => item.status === "failed").length;

  return (
    <View className="mx-3 my-1 rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((prev) => !prev)}
        className="flex-row items-center gap-2"
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="flex-1 text-xs font-t3-medium text-foreground">
          <T>
            <Plural
              n={props.items.length}
              one={
                <>
                  <Var>{props.items.length}</Var> routine run
                </>
              }
            >
              <Var>{props.items.length}</Var> consecutive routine runs
            </Plural>
          </T>
        </Text>
        <Text className={cn("text-xs", failedCount > 0 ? "text-danger" : "text-foreground-muted")}>
          {failedCount > 0 ? (
            <T>
              <Var>{failedCount}</Var> failed
            </T>
          ) : (
            statusLabel(latest.status)
          )}
        </Text>
        <Text className="text-xs text-foreground-muted tabular-nums">
          {props.formatTime(latest.entry.message.createdAt)}
        </Text>
      </Pressable>
      {open ? (
        <View className="mt-2 gap-1.5 border-t border-border-subtle pt-2">
          {props.items.map((item) => (
            <RoutineRow key={item.key} entry={item.entry} status={item.status} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function RoutineRow(props: {
  readonly entry: OpenBotChannelMessage;
  readonly status: OpenBotChannelRoutineRunStatus;
}) {
  const statusLabel = useRunStatusLabel();
  return (
    <Folded
      label={props.entry.author.name}
      badge={statusLabel(props.status)}
      tone={props.status}
      text={expandChatTagReferences(props.entry.message.text)}
    />
  );
}

function ResetDivider() {
  return (
    <View className="flex-row items-center gap-3 py-2">
      <View className="h-px flex-1 bg-border" />
      <Text className="text-xs text-foreground-muted">
        <T context="divider: members forgot the messages above">New conversation</T>
      </Text>
      <View className="h-px flex-1 bg-border" />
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

const ChannelMarkdown = memo(function ChannelMarkdown(props: {
  readonly markdown: string;
  readonly own: boolean;
  readonly preserveSoftBreaks: boolean;
  readonly textStyle: MarkdownNativeTextStyle;
  readonly onLinkPress: (href: string) => void;
  readonly onGoToMessage?: ((citation: AssistantCitation) => void) | undefined;
  readonly onCiteText?: ((selection: string) => void) | undefined;
}) {
  return (
    <SelectableMarkdownText
      markdown={props.markdown}
      userMessage={props.own}
      textStyle={props.textStyle}
      preserveSoftBreaks={props.preserveSoftBreaks}
      onLinkPress={props.onLinkPress}
      onGoToMessage={props.onGoToMessage}
      onCiteText={props.onCiteText}
    />
  );
});

/** A bot's task assignment or handoff note, folded to one line and rendered as Markdown when opened. */
function Handoff({
  entry,
  hue,
  markdownTextStyle,
  onOpenLink,
  onJumpToMessage,
}: {
  readonly entry: OpenBotChannelMessage;
  readonly hue: number;
  readonly markdownTextStyle: MarkdownNativeTextStyle;
  readonly onOpenLink: (href: string) => void;
  readonly onJumpToMessage?: ((messageId: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const text = formatHandoffMarkdown(expandChatTagReferences(entry.message.text));
  const handleGoToMessage = useStableCallback((citation: AssistantCitation) => {
    onJumpToMessage?.(citation.messageId);
  });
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
          <ChannelMarkdown
            markdown={text}
            own={false}
            preserveSoftBreaks={false}
            textStyle={markdownTextStyle}
            onLinkPress={onOpenLink}
            onGoToMessage={onJumpToMessage ? handleGoToMessage : undefined}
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

function QuotedMessagePreview(props: {
  readonly replyToMessageId: string;
  readonly onJumpToMessage?: ((messageId: string) => void) | undefined;
}) {
  const messagesById = use(ChannelMessagesContext);
  const quoted = messagesById.get(props.replyToMessageId);
  if (quoted) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => props.onJumpToMessage?.(quoted.id)}
        className="mb-1 border-l-2 border-border pl-2 active:opacity-70"
      >
        <Text className="text-xs text-foreground-muted" numberOfLines={2}>
          <Text className="font-t3-medium text-xs text-foreground-muted">{quoted.author.name}</Text>{" "}
          {openBotQuoteText(channelMessageCopyText(quoted.message.text))}
        </Text>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => props.onJumpToMessage?.(props.replyToMessageId)}
      className="mb-1 border-l-2 border-border pl-2 active:opacity-70"
    >
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        <T>Replying to an earlier message</T>
      </Text>
    </Pressable>
  );
}

function MessageRow(props: {
  readonly entry: OpenBotChannelMessage;
  readonly continued: boolean;
  readonly decisionRoute: OpenBotChannelDecisionRoute | undefined;
  readonly ctx: ChannelTimelineContextValue;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(true);
  const [quoteSelection, setQuoteSelection] = useState<ReturnType<
    typeof collectMobileAssistantTextSelectors
  > | null>(null);
  const { entry, continued, ctx } = props;
  const message = entry.message;
  const own = isOwnOpenBotMessage(entry);
  const expandedRawText = expandChatTagReferences(message.text);
  const parsedCards = !own
    ? parseOpenBotMessageCards(expandedRawText)
    : { text: expandedRawText, cards: [] };
  const text = parsedCards.text;
  const bot = ctx.bots.find((candidate) => candidate.id === entry.author.id);
  const hue = lookOf(ctx.bots, entry.author.id).hue;
  const streaming = message.status === "streaming";
  const collapsible = entry.author.kind === "agent" && !streaming && isLongChannelMessage(text);
  const collapsed = collapsible && !expanded;
  const readable = entry.author.kind == "agent" && !streaming && message.text.trim().length > 0;
  const citeWithSelector = (selector: {
    readonly text: string;
    readonly start: number;
    readonly end: number;
    readonly prefix: string;
    readonly suffix: string;
  }) => {
    ctx.actions.onCite?.(entry, {
      version: 1,
      environmentId: ctx.environmentId,
      threadId: ThreadId.make(`openbot-channel:${entry.channelId}`),
      messageId: MessageId.make(entry.id),
      ...selector,
    });
    setQuoteSelection(null);
  };
  const citeSelection = (rawSelection: string) => {
    if (ctx.archived || !ctx.actions.onCite) return;
    const excerpt = rawSelection.trim();
    if (!excerpt) return;
    if (excerpt.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) {
      Dialog.alert(
        gt`Quote is too long`,
        gt`Select up to ${{ max: ASSISTANT_CITATION_MAX_TEXT_LENGTH.toLocaleString() }} characters to cite.`,
      );
      return;
    }
    const selectors = collectMobileAssistantTextSelectors(text, "0:0", excerpt, m);
    if (selectors.length === 1) {
      citeWithSelector(selectors[0]!.selector);
      return;
    }
    if (selectors.length > 1) {
      setQuoteSelection(selectors);
      return;
    }
    const index = text.indexOf(excerpt);
    const selector =
      index >= 0
        ? createAssistantTextSelector(text, index, index + excerpt.length)
        : { text: excerpt, start: 0, end: excerpt.length, prefix: "", suffix: "" };
    if (!selector) return;
    citeWithSelector(selector);
  };
  const stableCiteSelection = useStableCallback(citeSelection);
  const stableGoToMessage = useStableCallback((citation: AssistantCitation) => {
    ctx.actions.onJumpToMessage?.(citation.messageId);
  });
  const mappedAttachments = useMemo(
    () =>
      message.attachments && message.attachments.length > 0
        ? message.attachments.map((attachment): ChatAttachment => ({
            type: attachment.kind,
            id: ChatAttachmentId.make(attachment.id),
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.size,
          }))
        : null,
    [message.attachments],
  );
  const actions = [
    ...(ctx.archived ? [] : [{ id: "reply", title: gt`Reply`, image: "arrow.uturn.backward" }]),
    ...(!ctx.archived && text.trim().length > 0 && ctx.actions.onCite
      ? [{ id: "quote", title: gt`Quote excerpt`, image: "text.quote" }]
      : []),
    ...(text.length > 0 ? [{ id: "copy", title: gt`Copy`, image: "doc.on.doc" }] : []),
    ...(ctx.archived || streaming || (!own && !ctx.canAdmin)
      ? []
      : [
          {
            id: "delete",
            title: gt`Delete message`,
            image: "trash",
            attributes: { destructive: true },
          },
        ]),
    ...(ctx.actions.onTogglePin
      ? [
          {
            id: "pin",
            title: ctx.actions.pinnedIds?.has(entry.id) ? gt`Unpin message` : gt`Pin message`,
            image: ctx.actions.pinnedIds?.has(entry.id) ? "pin.slash" : "pin",
          },
        ]
      : []),
    ...(ctx.actions.onToggleReaction
      ? CHANNEL_QUICK_REACTIONS.map((emoji) => ({
          id: `react:${emoji}`,
          title:
            ctx.actions.viewerReactions?.[entry.id] === emoji
              ? gt`Remove ${{ emoji }}`
              : gt`React ${{ emoji }}`,
        }))
      : []),
  ];
  const isPinned = ctx.actions.pinnedIds?.has(entry.id) === true;
  const reactionChips = resolveMessageReactionChips({
    messageId: entry.id,
    serverReactionsByMessage: ctx.actions.reactionsByMessage,
    serverViewerReactions: ctx.actions.serverViewerReactions,
    viewerReactions: ctx.actions.viewerReactions,
  });
  const reactionsRow =
    reactionChips.length > 0 ? (
      <View
        className={cn(
          "mt-1 flex-row flex-wrap items-center gap-1.5",
          own ? "justify-end" : "justify-start",
        )}
      >
        {reactionChips.map((chip) => (
          <Pressable
            key={chip.emoji}
            accessibilityRole="button"
            disabled={!ctx.actions.onToggleReaction}
            onPress={() => ctx.actions.onToggleReaction?.(entry, chip.emoji)}
            className={cn(
              "flex-row items-center gap-1 rounded-full border px-2 py-0.5 active:opacity-70",
              chip.reactedByViewer
                ? "border-primary/60 bg-primary/15"
                : "border-border-subtle bg-subtle",
            )}
          >
            <Text className="text-xs text-foreground">{chip.emoji}</Text>
            <Text className="font-t3-medium text-[11px] tabular-nums text-foreground-secondary">
              {chip.count}
            </Text>
          </Pressable>
        ))}
      </View>
    ) : null;
  const tools = (
    <View className="flex-row items-center gap-1">
      {isPinned ? (
        <SymbolView name="pin" size={12} tintColorClassName="accent-foreground-muted" />
      ) : null}
      {readable ? (
        <ReadAloudButton
          id={channelMessageReadAloudId(ctx.environmentId, entry)}
          text={message.text}
          buttonSize={28}
          iconSize={14}
          windowsDrivePaths={ctx.windowsDrivePaths}
        />
      ) : null}
      {actions.length > 0 ? (
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={gt`Message actions`}
          actions={actions}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "reply") ctx.actions.onReply(entry);
            else if (nativeEvent.event === "quote") {
              const snippet = openBotQuoteText(channelMessageCopyText(message.text))
                .slice(0, 240)
                .trim();
              if (snippet) citeSelection(snippet);
            } else if (nativeEvent.event === "copy")
              copyTextWithHaptic(channelMessageCopyText(message.text));
            else if (nativeEvent.event === "pin") ctx.actions.onTogglePin?.(entry);
            else if (nativeEvent.event.startsWith("react:")) {
              const emoji = nativeEvent.event.slice("react:".length);
              if (emoji) ctx.actions.onToggleReaction?.(entry, emoji);
            } else if (nativeEvent.event === "delete") ctx.actions.onDelete(entry);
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
  const quote =
    message.replyToMessageId != null ? (
      <QuotedMessagePreview
        replyToMessageId={message.replyToMessageId}
        onJumpToMessage={ctx.actions.onJumpToMessage}
      />
    ) : null;
  const attachments = mappedAttachments ? (
    <View className="w-full max-w-[280px]">
      <MessageAttachmentList
        environmentId={ctx.environmentId}
        attachments={mappedAttachments}
        onPressPreview={ctx.actions.onPressPreview}
        onPlaybackStart={() => undefined}
      />
    </View>
  ) : null;
  const markdown = (
    <ChannelMarkdown
      markdown={text}
      own={own}
      preserveSoftBreaks={own}
      textStyle={ctx.markdownTextStyle}
      onLinkPress={ctx.onOpenLink}
      onGoToMessage={ctx.actions.onJumpToMessage ? stableGoToMessage : undefined}
      onCiteText={!ctx.archived && ctx.actions.onCite ? stableCiteSelection : undefined}
    />
  );
  const quoteChooserSheet =
    quoteSelection && quoteSelection.length > 0 && ctx.actions.onCite ? (
      <Sheet title={gt`Choose quote source`} onClose={() => setQuoteSelection(null)}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ padding: 20 }}
        >
          <ListSection
            title={gt`This text appears more than once. Choose the passage you selected.`}
          >
            {quoteSelection.map((choice) => (
              <ListActionRow
                key={choice.selector.start}
                label={gt`Occurrence ${{ index: choice.index + 1 }} of ${{ count: choice.count }}`}
                description={`${choice.selector.prefix}${choice.selector.text}${choice.selector.suffix}`}
                onPress={() => citeWithSelector(choice.selector)}
              />
            ))}
          </ListSection>
        </ScrollView>
      </Sheet>
    ) : null;

  if (own) {
    return (
      <View className={cn("items-end gap-1", !continued && "mt-2")}>
        {quote}
        {attachments}
        {message.text.trim().length > 0 ? (
          <View className="max-w-[85%] rounded-2xl bg-primary/15 px-3.5 py-2.5">{markdown}</View>
        ) : null}
        {reactionsRow}
        <View className="flex-row items-center gap-2">
          {status}
          {tools}
          <Text className="text-xs tabular-nums text-foreground-muted">
            {ctx.formatTime(message.createdAt)}
          </Text>
        </View>
        {props.decisionRoute ? (
          <View className="self-end">
            <DecisionRoutePill route={props.decisionRoute} bots={ctx.bots} />
          </View>
        ) : null}
        {quoteChooserSheet}
      </View>
    );
  }

  return (
    <View className={cn("flex-row gap-2.5", !continued && "mt-3")}>
      <View className="w-[30px]">
        {continued ? null : (
          <MemberAvatar
            environmentId={ctx.environmentId}
            bots={ctx.bots}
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
              {ctx.formatTime(message.createdAt)}
            </Text>
          </View>
        )}
        {quote}
        {text.length > 0 ? (
          <View style={collapsed ? { maxHeight: 260, overflow: "hidden" } : undefined}>
            {markdown}
          </View>
        ) : null}
        {parsedCards.cards.length > 0 ? (
          <OpenBotChatCardList
            environmentId={ctx.environmentId}
            cards={parsedCards.cards}
            botId={entry.author.kind === "agent" ? entry.author.id : (bot?.id ?? null)}
            onOpenLink={ctx.onOpenLink}
            onReply={ctx.archived ? undefined : ctx.onSendCardReply}
          />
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
        {reactionsRow}
        {props.decisionRoute ? (
          <DecisionRoutePill route={props.decisionRoute} bots={ctx.bots} />
        ) : null}
        <View className="min-h-7 flex-row items-center gap-2">
          {status}
          {tools}
        </View>
      </View>
      {quoteChooserSheet}
    </View>
  );
}
