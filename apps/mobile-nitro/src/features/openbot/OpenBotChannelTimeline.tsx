import { AuthAccessWriteScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/server.ts";
import {
  ChatAttachmentId,
  MessageId,
  isOwnOpenBotMessage,
  type AssistantCitation,
  type ChatAttachment,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelDecisionRoute,
  type OpenBotChannelMessage,
  type OpenBotChannelRoutineRunStatus,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  assistantCitationLabel,
  assistantCitationsToPlainText,
  collectAssistantCitations,
} from "@t3tools/shared/assistantCitations";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import {
  formatHandoffMarkdown,
  isLongChannelMessage,
  type ChannelRow,
} from "@t3tools/shared/openbotChannelPresentation";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { msg } from "gt-i18n";
import { Fragment, useState, type ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";
import {
  AttachmentFileCard,
  isMediaAttachment,
  UserMessageMedia,
} from "../thread/MessageAttachments.tsx";
import { ReadAloudButton } from "../voice/ReadAloud.tsx";
import {
  citeSelection,
  openAssistantCitationSheet,
  openQuoteAssistantMessageSheet,
} from "../thread/AssistantCitationSheet.tsx";
import { parseOpenBotMessageCards } from "@t3tools/shared/openbotChatCards";
import { MessageMarkdown } from "../thread/MessageMarkdown.tsx";
import { OpenBotChatCardList } from "./OpenBotChatCards.tsx";
import { hueName, lookOf, MemberAvatar } from "./OpenBotAvatars.tsx";
import { CHANNEL_QUICK_REACTIONS, resolveMessageReactionChips } from "./openbotChannelMarks.ts";

const MEDIA_WIDTH = 260;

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
  readonly onJumpToMessage?: (messageId: string) => void;
  readonly onSendCardReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}

export function useRunStatusLabel() {
  const m = useMessages();
  return (status: OpenBotChannelRoutineRunStatus) => {
    switch (status) {
      case "queued":
        return m(msg("Queued"));
      case "running":
        return m(msg("Running"));
      case "needs-attention":
        return m(msg("Needs attention"));
      case "succeeded":
        return m(msg("Succeeded"));
      case "failed":
        return m(msg("Failed"));
      case "interrupted":
        return m(msg("Interrupted"));
      case "cancelled":
        return m(msg("Cancelled"));
    }
  };
}

export type RoutineChannelRow = Extract<ChannelRow, { readonly kind: "routine" }>;

export type DisplayChannelRow =
  | ChannelRow
  | {
      readonly kind: "routine-group";
      readonly key: string;
      readonly items: ReadonlyArray<RoutineChannelRow>;
    };

export function foldConsecutiveRoutineRuns(
  rows: ReadonlyArray<ChannelRow>,
  unreadFromId: string | null = null,
): ReadonlyArray<DisplayChannelRow> {
  const result: DisplayChannelRow[] = [];
  let runBatch: RoutineChannelRow[] = [];

  const flushBatch = () => {
    if (runBatch.length === 0) return;
    if (runBatch.length === 1) {
      result.push(runBatch[0]!);
    } else {
      result.push({
        kind: "routine-group",
        key: `routine-group:${runBatch[0]!.key}`,
        items: runBatch,
      });
    }
    runBatch = [];
  };

  for (const row of rows) {
    if (row.kind === "routine" && row.key !== unreadFromId) {
      runBatch.push(row);
    } else {
      flushBatch();
      result.push(row);
    }
  }
  flushBatch();
  return result;
}

export function ChannelTimelineRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly row: DisplayChannelRow;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly waits: ReadonlyArray<ReactNode> | undefined;
  readonly decisionRoutes?: Readonly<Record<string, OpenBotChannelDecisionRoute>> | undefined;
  readonly unreadFromId: string | null;
  readonly searchMatch?: "active" | "match" | undefined;
  readonly archived: boolean;
  readonly actions: ChannelTimelineActions;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { row, bots, searchMatch } = props;
  const canAdmin = useEnvironmentScope(props.threadRef.environmentId, AuthAccessWriteScope);
  const environmentId = props.threadRef.environmentId;
  const statusLabel = useRunStatusLabel();
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;
  return (
    <View layout={{ paddingBottom: 4 }}>
      <View
        layout={
          searchMatch
            ? {
                paddingLeft: 8,
                paddingRight: 8,
                paddingTop: 4,
                paddingBottom: 4,
                borderWidth: searchMatch === "active" ? 1 : 0,
              }
            : undefined
        }
        style={
          searchMatch === "active"
            ? {
                background: themeColorWithAlpha(theme.primary, 0.14),
                borderColor: theme.primary,
                cornerRadius: 12,
              }
            : searchMatch === "match"
              ? {
                  background: themeColorWithAlpha(theme.primary, 0.06),
                  cornerRadius: 12,
                }
              : undefined
        }
      >
        {row.kind !== "day" && row.key === props.unreadFromId ? <UnreadDivider /> : null}
        {row.kind === "day" ? (
          <DaySeparator at={row.at} />
        ) : row.kind === "routing" ? (
          <View
            layout={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              paddingTop: 4,
              paddingBottom: 4,
            }}
          >
            <Text fontSize={12} color={theme.secondary}>
              {row.routing.action === "assigned"
                ? m(msg({ context: "a channel request went to this bot" })`Assigned to`)
                : m(
                    msg({
                      context: "this bot keeps working on the channel request",
                    })`Continuing with`,
                  )}
            </Text>
            {row.routing.agentIds.map((agentId) => (
              <Fragment key={agentId}>
                <MemberAvatar
                  environmentId={environmentId}
                  bots={bots}
                  id={agentId}
                  name={botName(agentId)}
                  size={16}
                />
                <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                  {botName(agentId)}
                </Text>
              </Fragment>
            ))}
          </View>
        ) : row.kind === "routine-group" ? (
          <FoldedRoutineGroup items={row.items} statusLabel={statusLabel} />
        ) : row.kind === "routine" ? (
          <Folded
            label={row.entry.author.name}
            badge={statusLabel(row.status)}
            tone={row.status}
            text={expandChatTagReferences(row.entry.message.text)}
          />
        ) : row.kind === "reset" ? (
          <Divider
            label={m(
              msg({ context: "divider: members forgot the messages above" })`New conversation`,
            )}
            color={theme.secondary}
            line={theme.border}
          />
        ) : row.kind === "notice" ? (
          <Text
            fontSize={12}
            color={theme.secondary}
            numberOfLines={0}
            layout={{ alignSelf: "center", paddingTop: 4, paddingBottom: 4 }}
          >
            {row.entry.message.text}
          </Text>
        ) : row.kind === "handoff" ? (
          <Handoff
            threadRef={props.threadRef}
            entry={row.entry}
            hue={lookOf(bots, row.entry.author.id).hue}
          />
        ) : row.kind === "commentary" ? (
          <Commentary entry={row.entry} hue={lookOf(bots, row.entry.author.id).hue} />
        ) : (
          <MessageRow
            canAdmin={canAdmin}
            threadRef={props.threadRef}
            entry={row.entry}
            continued={row.continued}
            messages={props.messages}
            bots={bots}
            decisionRoute={row.entry.decisionRoute ?? props.decisionRoutes?.[row.entry.id]}
            archived={props.archived}
            actions={props.actions}
          />
        )}
        {props.waits}
      </View>
    </View>
  );
}

export function ChannelTimeline(props: {
  readonly threadRef: ScopedThreadRef;
  readonly rows: ReadonlyArray<DisplayChannelRow>;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly waits: ReadonlyMap<string, ReactNode[]>;
  readonly decisionRoutes?: Readonly<Record<string, OpenBotChannelDecisionRoute>> | undefined;
  readonly unreadFromId: string | null;
  readonly searchMatchIds?: ReadonlySet<string> | undefined;
  readonly activeSearchMatchId?: string | null | undefined;
  readonly archived: boolean;
  readonly actions: ChannelTimelineActions;
}) {
  return (
    <View>
      {props.rows.map((row) => {
        const isRoutineGroup = row.kind === "routine-group";
        const groupHasActive =
          isRoutineGroup && row.items.some((item) => props.activeSearchMatchId === item.key);
        const groupHasMatch =
          isRoutineGroup && row.items.some((item) => props.searchMatchIds?.has(item.key) === true);
        const isActive = props.activeSearchMatchId === row.key || groupHasActive;
        const isMatch = isActive || props.searchMatchIds?.has(row.key) === true || groupHasMatch;
        const searchMatch = isActive ? "active" : isMatch ? "match" : undefined;
        return (
          <ChannelTimelineRow
            key={row.key}
            threadRef={props.threadRef}
            row={row}
            messages={props.messages}
            bots={props.bots}
            waits={props.waits.get(row.key)}
            decisionRoutes={props.decisionRoutes}
            unreadFromId={props.unreadFromId}
            searchMatch={searchMatch}
            archived={props.archived}
            actions={props.actions}
          />
        );
      })}
    </View>
  );
}

function Divider(props: { readonly label: string; readonly color: string; readonly line: string }) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingTop: 8,
        paddingBottom: 8,
      }}
    >
      <View layout={{ flex: 1, height: 1 }} style={{ background: props.line }} />
      <Text fontSize={12} fontWeight="medium" color={props.color}>
        {props.label}
      </Text>
      <View layout={{ flex: 1, height: 1 }} style={{ background: props.line }} />
    </View>
  );
}

function UnreadDivider() {
  const m = useMessages();
  const theme = useTheme();
  return <Divider label={m(msg("New messages"))} color={theme.primary} line={theme.primary} />;
}

function DaySeparator({ at }: { readonly at: string }) {
  const theme = useTheme();
  const locale = useFormattingLocale();
  const label = new Date(at).toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return (
    <View layout={{ alignItems: "center", paddingTop: 12, paddingBottom: 12 }}>
      <View
        layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 2, paddingBottom: 2 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <Text fontSize={12} color={theme.secondary}>
          {label}
        </Text>
      </View>
    </View>
  );
}

/** Two or more consecutive routine runs collapsed into a single expandable row. */
function FoldedRoutineGroup(props: {
  readonly items: ReadonlyArray<RoutineChannelRow>;
  readonly statusLabel: (status: OpenBotChannelRoutineRunStatus) => string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const failedCount = props.items.filter(
    (item) => item.status === "failed" || item.status === "needs-attention",
  ).length;
  const runningCount = props.items.filter(
    (item) => item.status === "running" || item.status === "queued",
  ).length;
  const summaryTone =
    failedCount > 0
      ? theme.dangerBackground
      : runningCount > 0
        ? theme.warningBackground
        : theme.subtle;
  const summaryText =
    failedCount > 0
      ? m(msg`${{ count: props.items.length }} routine runs · ${{ failed: failedCount }} failed`)
      : runningCount > 0
        ? m(msg`${{ count: props.items.length }} routine runs · ${{ active: runningCount }} active`)
        : m(msg`${{ count: props.items.length }} routine runs`);

  return (
    <View layout={{ alignItems: "center", gap: 4, paddingTop: 4, paddingBottom: 4 }}>
      <Pressable onPress={() => setOpen((value) => !value)}>
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 4,
            paddingBottom: 4,
          }}
          style={{ background: summaryTone, cornerRadius: 12 }}
        >
          <Icon name={open ? "chevron.down" : "chevron.right"} size={10} color={theme.secondary} />
          <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
            {summaryText}
          </Text>
        </View>
      </Pressable>
      {open ? (
        <View layout={{ gap: 4, width: "100%", paddingTop: 4 }}>
          {props.items.map((item) => (
            <Folded
              key={item.key}
              label={item.entry.author.name}
              badge={props.statusLabel(item.status)}
              tone={item.status}
              text={expandChatTagReferences(item.entry.message.text)}
            />
          ))}
        </View>
      ) : null}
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
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const badgeBackground =
    props.tone === "succeeded"
      ? "rgba(34, 197, 94, 0.15)"
      : props.tone === "failed"
        ? theme.dangerBackground
        : props.tone === "needs-attention"
          ? theme.warningBackground
          : theme.subtle;
  return (
    <Pressable onPress={() => setOpen((value) => !value)}>
      <View layout={{ alignItems: "center", gap: 4, paddingTop: 4, paddingBottom: 4 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
            {props.label}
          </Text>
          <View
            layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
            style={{ background: badgeBackground, cornerRadius: 10 }}
          >
            <Text fontSize={11} color={theme.secondary}>
              {props.badge}
            </Text>
          </View>
        </View>
        {open ? (
          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
            {props.text}
          </Text>
        ) : null}
      </View>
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
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <Pressable onPress={() => setOpen((value) => !value)}>
      <View layout={{ gap: 2, paddingTop: 2, paddingBottom: 2, paddingLeft: 40 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name={open ? "chevron.down" : "chevron.right"} size={10} color={theme.secondary} />
          <Text fontSize={12} fontWeight="medium" color={hueName(hue)}>
            {entry.author.name}
          </Text>
          {open ? null : (
            <Text fontSize={12} color={theme.secondary} numberOfLines={1} layout={{ flex: 1 }}>
              {entry.message.text}
            </Text>
          )}
        </View>
        {open ? (
          <Text
            fontSize={12}
            color={theme.secondary}
            numberOfLines={0}
            layout={{ paddingLeft: 14 }}
          >
            {entry.message.text}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** A bot's task assignment or handoff note, folded to one line and rendered as Markdown when opened. */
function Handoff({
  threadRef,
  entry,
  hue,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly entry: OpenBotChannelMessage;
  readonly hue: number;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const text = formatHandoffMarkdown(expandChatTagReferences(entry.message.text));
  return (
    <View layout={{ gap: 4, paddingTop: 2, paddingBottom: 2, paddingLeft: 40 }}>
      <Pressable onPress={() => setOpen((value) => !value)}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Icon name={open ? "chevron.down" : "chevron.right"} size={10} color={theme.secondary} />
          <Text fontSize={12} fontWeight="medium" color={hueName(hue)}>
            {entry.author.name}
          </Text>
          {open ? null : (
            <Text fontSize={12} color={theme.secondary} numberOfLines={1} layout={{ flex: 1 }}>
              {openBotQuoteText(text)}
            </Text>
          )}
        </View>
      </Pressable>
      {open ? (
        <View layout={{ flexDirection: "row", gap: 8, paddingLeft: 6 }}>
          <View layout={{ width: 2 }} style={{ background: theme.border }} />
          <View layout={{ flex: 1, minWidth: 0 }}>
            <MessageMarkdown threadRef={threadRef} text={text} />
          </View>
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
  const m = useMessages();
  const theme = useTheme();
  const names =
    route.targetBotNames.length > 0
      ? route.targetBotNames
      : route.targetBotIds.map((id) => bots.find((bot) => bot.id === id)?.name ?? id);
  if (names.length === 0) return null;
  const targets = names.join(", ");
  const confidence = Math.round(Math.min(100, Math.max(0, route.confidence)));
  const detail = [route.reason, route.modelLabel].filter(Boolean).join(" · ");
  const text =
    route.mode === "fallback"
      ? `${m(msg("Fallback route"))} · ${targets}`
      : `${m(msg("Dispatched by decision model"))} · ${targets} (${confidence}%)`;
  return (
    <View
      layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 3, paddingBottom: 3, marginTop: 4 }}
      style={{ background: theme.subtle, cornerRadius: 12 }}
    >
      <Text fontSize={11} color={theme.secondary} numberOfLines={2}>
        {detail ? `${text} · ${detail}` : text}
      </Text>
    </View>
  );
}

function MessageRow(props: {
  readonly canAdmin: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly entry: OpenBotChannelMessage;
  readonly continued: boolean;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly decisionRoute: OpenBotChannelDecisionRoute | undefined;
  readonly archived: boolean;
  readonly actions: ChannelTimelineActions;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(true);
  const { entry, continued } = props;
  const environmentId: EnvironmentId = props.threadRef.environmentId;
  const message = entry.message;
  const own = isOwnOpenBotMessage(entry);
  const expandedRawText = expandChatTagReferences(message.text);
  const parsedCards = !own
    ? parseOpenBotMessageCards(expandedRawText)
    : { text: expandedRawText, cards: [] };
  const text = parsedCards.text;
  const citations = own ? collectAssistantCitations(text) : [];
  const displayText = citations.length > 0 ? assistantCitationsToPlainText(text) : text;
  const bot = props.bots.find((candidate) => candidate.id === entry.author.id);
  const hue = lookOf(props.bots, entry.author.id).hue;
  const quoted =
    message.replyToMessageId != null
      ? props.messages.find((candidate) => candidate.id == message.replyToMessageId)
      : undefined;
  const streaming = message.status === "streaming";
  const collapsible = entry.author.kind === "agent" && !streaming && isLongChannelMessage(text);
  const collapsed = collapsible && !expanded;
  const menu = [
    ...(props.archived
      ? []
      : [{ id: "reply", title: m(msg("Reply")), systemImage: "arrowshape.turn.up.left" }]),
    ...(!props.archived && text.trim().length > 0 && props.actions.onCite
      ? [{ id: "quote", title: m(msg("Quote passage")), systemImage: "text.quote" }]
      : []),
    ...(text.length > 0 ? [{ id: "copy", title: m(msg("Copy")), systemImage: "doc.on.doc" }] : []),
    ...(props.actions.onTogglePin
      ? [
          {
            id: "pin",
            title: props.actions.pinnedIds?.has(entry.id)
              ? m(msg("Unpin message"))
              : m(msg("Pin message")),
            systemImage: props.actions.pinnedIds?.has(entry.id) ? "pin.slash" : "pin",
          },
        ]
      : []),
    ...(props.actions.onToggleReaction
      ? CHANNEL_QUICK_REACTIONS.map((emoji) => ({
          id: `react:${emoji}`,
          title:
            props.actions.viewerReactions?.[entry.id] === emoji
              ? m(msg`Remove ${{ emoji }}`)
              : m(msg`React ${{ emoji }}`),
        }))
      : []),
    ...(props.archived || streaming || (!own && !props.canAdmin)
      ? []
      : [
          {
            id: "delete",
            title: m(msg("Delete message")),
            systemImage: "trash",
            destructive: true,
          },
        ]),
  ];
  const onSelect = (id: string) => {
    if (id === "reply") props.actions.onReply(entry);
    else if (id === "quote") {
      openQuoteAssistantMessageSheet({
        environmentId,
        threadId: props.threadRef.threadId,
        messageId: MessageId.make(entry.id),
        markdown: text,
        onCite: (citation) => props.actions.onCite?.(entry, citation),
      });
    } else if (id === "copy") copyText(displayText);
    else if (id === "pin") props.actions.onTogglePin?.(entry);
    else if (id.startsWith("react:")) {
      const emoji = id.slice("react:".length);
      if (emoji) props.actions.onToggleReaction?.(entry, emoji);
    } else if (id === "delete") props.actions.onDelete(entry);
  };
  const isPinned = props.actions.pinnedIds?.has(entry.id) === true;
  const reactionChips = resolveMessageReactionChips({
    messageId: entry.id,
    serverReactionsByMessage: props.actions.reactionsByMessage,
    serverViewerReactions: props.actions.serverViewerReactions,
    viewerReactions: props.actions.viewerReactions,
  });
  const reactionsRow =
    reactionChips.length > 0 ? (
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: own ? "flex-end" : "flex-start",
          gap: 6,
          marginTop: 4,
        }}
      >
        {reactionChips.map((chip) => (
          <Pressable
            key={chip.emoji}
            disabled={!props.actions.onToggleReaction}
            onPress={() => props.actions.onToggleReaction?.(entry, chip.emoji)}
          >
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingLeft: 8,
                paddingRight: 8,
                paddingTop: 2,
                paddingBottom: 2,
                borderWidth: 1,
              }}
              style={{
                background: chip.reactedByViewer
                  ? themeColorWithAlpha(theme.primary, 0.16)
                  : theme.subtle,
                borderColor: chip.reactedByViewer ? theme.primary : theme.border,
                cornerRadius: 999,
              }}
            >
              <Text fontSize={12} color={theme.foreground}>
                {chip.emoji}
              </Text>
              <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
                {String(chip.count)}
              </Text>
            </View>
          </Pressable>
        ))}
      </View>
    ) : null;
  const time = formatMessageTimestamp(message.createdAt);
  const status =
    message.status === "failed" ? (
      <Text fontSize={12} color={theme.danger}>
        {m(msg({ context: "a channel message did not finish" })`Failed`)}
      </Text>
    ) : message.status === "interrupted" ? (
      <Text fontSize={12} color={theme.secondary}>
        {m(msg({ context: "a channel message was cut short" })`Stopped`)}
      </Text>
    ) : null;
  const quote = quoted ? (
    <Pressable onPress={() => props.actions.onJumpToMessage?.(quoted.id)}>
      <View layout={{ flexDirection: "row", gap: 8, marginBottom: 4 }}>
        <View layout={{ width: 2 }} style={{ background: theme.border }} />
        <Text fontSize={12} color={theme.secondary} numberOfLines={2} layout={{ flexShrink: 1 }}>
          {`${quoted.author.name} ${openBotQuoteText(quoted.message.text)}`}
        </Text>
      </View>
    </Pressable>
  ) : null;
  const attachments: ChatAttachment[] = (message.attachments ?? []).map((attachment) => ({
    type: attachment.kind,
    id: ChatAttachmentId.make(attachment.id),
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.size,
  }));
  const media = attachments.filter(isMediaAttachment);
  const files = attachments.filter((attachment) => !isMediaAttachment(attachment));
  const attachmentViews =
    attachments.length > 0 ? (
      <View layout={{ gap: 6, alignItems: own ? "flex-end" : "flex-start" }}>
        {media.length > 0 ? (
          <UserMessageMedia
            threadRef={props.threadRef}
            attachments={media}
            maxWidth={MEDIA_WIDTH}
          />
        ) : null}
        {files.map((attachment) => (
          <AttachmentFileCard
            key={attachment.id}
            threadRef={props.threadRef}
            attachment={attachment}
            maxWidth={MEDIA_WIDTH}
            download
          />
        ))}
      </View>
    ) : null;

  if (own) {
    return (
      <ContextMenu items={menu} onSelect={onSelect}>
        <View layout={{ alignItems: "flex-end", gap: 4, marginTop: continued ? 0 : 8 }}>
          {quote}
          {attachmentViews}
          {citations.length > 0 || displayText.trim().length > 0 ? (
            <View
              layout={{
                maxWidth: "85%",
                gap: 8,
                paddingLeft: 14,
                paddingRight: 14,
                paddingTop: 10,
                paddingBottom: 10,
              }}
              style={{ background: theme.userBubble, cornerRadius: 18 }}
            >
              {citations.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {citations.map((match) => (
                    <Pressable
                      key={`${match.start}:${match.end}`}
                      onPress={() =>
                        openAssistantCitationSheet({
                          citation: match.citation,
                          onOpenThread: (target) =>
                            props.actions.onJumpToMessage?.(target.messageId),
                        })
                      }
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 4,
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 4,
                        paddingBottom: 4,
                      }}
                      style={{
                        background: `${theme.userBubbleForeground}20`,
                        cornerRadius: 10,
                      }}
                    >
                      <Icon name="text.bubble" size={11} color={theme.userBubbleForeground} />
                      <Text
                        fontSize={12}
                        fontWeight="medium"
                        color={theme.userBubbleForeground}
                        numberOfLines={1}
                        iosRenderer="label"
                      >
                        {assistantCitationLabel(match.citation)}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
              {displayText.trim().length > 0 ? (
                <MessageMarkdown
                  threadRef={props.threadRef}
                  text={displayText}
                  variant="userBubble"
                />
              ) : null}
            </View>
          ) : null}
          {reactionsRow}
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {isPinned ? <Icon name="pin" size={11} color={theme.secondary} /> : null}
            {status}
            <Text fontSize={12} color={theme.secondary}>
              {time}
            </Text>
          </View>
          {props.decisionRoute ? (
            <DecisionRoutePill route={props.decisionRoute} bots={props.bots} />
          ) : null}
        </View>
      </ContextMenu>
    );
  }

  return (
    <ContextMenu items={menu} onSelect={onSelect}>
      <View layout={{ flexDirection: "row", gap: 10, marginTop: continued ? 0 : 12 }}>
        <View layout={{ width: 30 }}>
          {continued ? null : (
            <MemberAvatar
              environmentId={environmentId}
              bots={props.bots}
              id={entry.author.id}
              name={entry.author.name}
              size={30}
            />
          )}
        </View>
        <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
          {continued ? null : (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Text fontSize={14} fontWeight="semibold" color={hueName(hue)}>
                {entry.author.name}
              </Text>
              {bot && bot.title.length > 0 ? (
                <Text fontSize={12} color={theme.secondary}>
                  {bot.title}
                </Text>
              ) : null}
              <Text fontSize={12} color={theme.secondary}>
                {time}
              </Text>
            </View>
          )}
          {quote}
          {text.length > 0 ? (
            <View
              layout={
                collapsed
                  ? { maxHeight: 260, overflow: "hidden" }
                  : { maxHeight: undefined, overflow: "visible" }
              }
            >
              <MessageMarkdown
                threadRef={props.threadRef}
                text={text}
                streaming={streaming}
                onCite={
                  !props.archived && props.actions.onCite
                    ? citeSelection(
                        {
                          environmentId,
                          threadId: props.threadRef.threadId,
                          messageId: MessageId.make(entry.id),
                        },
                        (citation) => props.actions.onCite?.(entry, citation),
                      )
                    : undefined
                }
              />
            </View>
          ) : null}
          {parsedCards.cards.length > 0 ? (
            <OpenBotChatCardList
              environmentId={environmentId}
              cards={parsedCards.cards}
              botId={entry.author.kind === "agent" ? entry.author.id : (bot?.id ?? null)}
              onReply={props.archived ? undefined : props.actions.onSendCardReply}
            />
          ) : null}
          {collapsible ? (
            <Pressable
              onPress={() => setExpanded((value) => !value)}
              layout={{ alignSelf: "flex-start", paddingTop: 4, paddingBottom: 4 }}
            >
              <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
                {expanded ? m(msg("Show less")) : m(msg("Show more"))}
              </Text>
            </Pressable>
          ) : null}
          {attachmentViews}
          {reactionsRow}
          {props.decisionRoute ? (
            <View layout={{ alignSelf: "flex-start" }}>
              <DecisionRoutePill route={props.decisionRoute} bots={props.bots} />
            </View>
          ) : null}
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {isPinned ? <Icon name="pin" size={11} color={theme.secondary} /> : null}
            {entry.author.kind == "agent" && !streaming && message.text.trim() ? (
              <ReadAloudButton
                id={`${environmentId}:${props.threadRef.threadId}:${entry.id}`}
                text={message.text}
              />
            ) : null}
            {status}
          </View>
        </View>
      </View>
    </ContextMenu>
  );
}
