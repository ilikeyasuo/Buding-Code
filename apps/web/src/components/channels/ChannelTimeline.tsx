import { useAtomValue } from "@effect/atom-react";
import {
  LegendList,
  type LegendListProps,
  type LegendListRef,
  type MaintainScrollAtEndOptions,
} from "@legendapp/list/react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { OPENBOT_MESSAGE_REACTIONS, type OpenBotBot } from "@t3tools/contracts/openbot";
import {
  isOwnOpenBotMessage,
  type OpenBotChannelDecisionRoute,
  type OpenBotChannelMessage,
  type OpenBotChannelRoutineRunStatus,
} from "@t3tools/contracts/openbotChannels";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { Plural, T, useGT, useLocale, Var } from "gt-react";
import {
  ChevronRightIcon,
  CornerUpLeftIcon,
  HashIcon,
  LayersIcon,
  MailIcon,
  MoreHorizontalIcon,
  PinIcon,
  PinOffIcon,
  RouteIcon,
  SmilePlusIcon,
  Trash2Icon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  memo,
  use,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentScope } from "../../state/session";
import { formatShortTimestamp } from "../../timestampFormat";

type TimestampFormat = Parameters<typeof formatShortTimestamp>[1];
import ChatMarkdown from "../ChatMarkdown";
import {
  focusCitationTargetIfIdle,
  scrollCitationTargetIntoView,
} from "../chat/AssistantCitationSource";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { ReadAloudButton } from "../chat/ReadAloudButton";
import {
  OpenBotMessageCards,
  useOpenBotMessageCardHandlers,
} from "../chat/openbot/OpenBotMessageCards";
import { useOpenBotCompactMessageActions } from "../chat/openbot/openbotPreferenceReader";
import { useSelectionCopy } from "../chat/openbot/selectionCopy";
import {
  extractOpenBotCardsFromToolResults,
  parseOpenBotMessageCards,
  type OpenBotChatCardPayload,
} from "../chat/openbot/parseOpenBotChatCards";
import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import { Badge } from "../ui/badge";
import { runStatusVariant, useRunStatusLabel } from "./ChannelRoutines";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { ChannelAttachments } from "./ChannelAttachments";
import { botLook, MemberAvatar } from "./ChannelAvatar";
import { channelCitationThreadId, channelMessageCopyText } from "./channelCitations";
import { channelMarksKey, useChannelMessageMarksStore } from "./channelMessageMarksStore";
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
  readonly onMarkUnread?: ((entry: OpenBotChannelMessage) => void) | undefined;
  readonly onSendToChannel?: ((text: string) => void) | undefined;
  readonly onJumpToMessage?: (messageId: string, fromMessageId?: string) => void;
  readonly onSendReply?: (text: string, replyToMessageId?: string) => Promise<boolean>;
  readonly onInsertQuote?: (text: string) => void;
}

export interface ChannelTimelineProps {
  readonly environmentId: EnvironmentId;
  readonly rows: ReadonlyArray<ChannelRow>;
  readonly messages: ReadonlyArray<OpenBotChannelMessage>;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly waits: ReadonlyMap<string, ReadonlyArray<ReactNode>>;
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
  readonly listRef?: ((list: LegendListRef | null) => (() => void) | void) | undefined;
  readonly maintainScrollAtEnd?: boolean | MaintainScrollAtEndOptions | undefined;
  readonly maintainVisibleContentPosition?: boolean | undefined;
  readonly initialScrollAtEnd?: boolean | undefined;
  readonly onScroll?: LegendListProps<ChannelRow>["onScroll"];
  readonly onLoad?: LegendListProps<ChannelRow>["onLoad"];
  readonly onLayout?: LegendListProps<ChannelRow>["onLayout"];
  readonly listHeader?: ReactElement | null | undefined;
}

interface ChannelTimelineRowContextValue {
  readonly environmentId: EnvironmentId;
  readonly windowsDrivePaths: boolean | undefined;
  readonly archived: boolean;
  readonly canAdmin: boolean;
  readonly canSend: boolean;
  readonly canDeleteMessage: boolean;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly botsById: ReadonlyMap<string, OpenBotBot>;
  readonly timestampFormat: TimestampFormat;
  readonly statusLabel: (status: OpenBotChannelRoutineRunStatus) => string;
  readonly actions: ChannelTimelineActions;
  readonly onOpenBotDm: (bot: OpenBotBot) => void;
  readonly onCollapseMessage: ((messageId: string) => void) | undefined;
}

const ChannelTimelineRowContext = createContext<ChannelTimelineRowContextValue | null>(null);

type RoutineChannelRow = Extract<ChannelRow, { readonly kind: "routine" }>;

type DisplayChannelRow =
  | ChannelRow
  | {
      readonly kind: "routine-group";
      readonly key: string;
      readonly items: ReadonlyArray<RoutineChannelRow>;
    };

function foldConsecutiveRoutineRuns(
  rows: ReadonlyArray<ChannelRow>,
  unreadFromId: string | null,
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

const channelRowKeyExtractor = (row: DisplayChannelRow) => row.key;
const channelRowItemType = (row: DisplayChannelRow) => row.kind;

const nameTint = (id: string, hue?: number | null) => ({
  color: `oklch(0.55 0.14 ${hue ?? memberHue(id)})`,
});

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

function channelMessagesEqual(
  a: OpenBotChannelMessage | undefined,
  b: OpenBotChannelMessage | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.id !== b.id ||
    a.channelId !== b.channelId ||
    a.sequence !== b.sequence ||
    a.taskId !== b.taskId ||
    a.superseded !== b.superseded ||
    a.own !== b.own ||
    a.author.kind !== b.author.kind ||
    a.author.id !== b.author.id ||
    a.author.name !== b.author.name ||
    !decisionRoutesEqual(a.decisionRoute, b.decisionRoute)
  ) {
    return false;
  }
  const am = a.message;
  const bm = b.message;
  if (
    am.id !== bm.id ||
    am.author !== bm.author ||
    am.text !== bm.text ||
    am.createdAt !== bm.createdAt ||
    am.status !== bm.status ||
    am.itemType !== bm.itemType ||
    am.replyToMessageId !== bm.replyToMessageId
  ) {
    return false;
  }
  const aa = am.attachments;
  const ba = bm.attachments;
  if (aa === ba) return true;
  if (!aa || !ba || aa.length !== ba.length) return false;
  for (let index = 0; index < aa.length; index += 1) {
    const left = aa[index]!;
    const right = ba[index]!;
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      left.size !== right.size ||
      left.previewUrl !== right.previewUrl
    ) {
      return false;
    }
  }
  return true;
}

function channelRowsEqual(a: DisplayChannelRow, b: DisplayChannelRow): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  switch (a.kind) {
    case "day":
      return b.kind === "day" && a.at === b.at;
    case "routing":
      return (
        b.kind === "routing" &&
        a.routing.action === b.routing.action &&
        a.routing.agentIds.length === b.routing.agentIds.length &&
        a.routing.agentIds.every((id, index) => id === b.routing.agentIds[index])
      );
    case "routine":
      return (
        b.kind === "routine" && a.status === b.status && channelMessagesEqual(a.entry, b.entry)
      );
    case "routine-group":
      return (
        b.kind === "routine-group" &&
        a.items.length === b.items.length &&
        a.items.every(
          (item, index) =>
            item.key === b.items[index]!.key &&
            item.status === b.items[index]!.status &&
            channelMessagesEqual(item.entry, b.items[index]!.entry),
        )
      );
    case "message":
      return (
        b.kind === "message" &&
        a.continued === b.continued &&
        channelMessagesEqual(a.entry, b.entry)
      );
    case "notice":
    case "handoff":
    case "reset":
    case "commentary":
      return b.kind === a.kind && channelMessagesEqual(a.entry, b.entry);
  }
}

interface ChannelTimelineRowProps {
  readonly row: DisplayChannelRow;
  readonly quoted: OpenBotChannelMessage | undefined;
  readonly showUnreadDivider: boolean;
  readonly searchMatch: "active" | "match" | undefined;
  readonly decisionRoute: OpenBotChannelDecisionRoute | undefined;
  readonly pendingDecision: boolean;
  readonly pendingSending: boolean;
  readonly forceExpanded: boolean;
  readonly waitNodes: ReadonlyArray<ReactNode> | undefined;
}

function areChannelTimelineRowPropsEqual(
  prev: ChannelTimelineRowProps,
  next: ChannelTimelineRowProps,
): boolean {
  return (
    prev.showUnreadDivider === next.showUnreadDivider &&
    prev.searchMatch === next.searchMatch &&
    prev.pendingDecision === next.pendingDecision &&
    prev.pendingSending === next.pendingSending &&
    prev.forceExpanded === next.forceExpanded &&
    prev.waitNodes === next.waitNodes &&
    decisionRoutesEqual(prev.decisionRoute, next.decisionRoute) &&
    channelMessagesEqual(prev.quoted, next.quoted) &&
    channelRowsEqual(prev.row, next.row)
  );
}

const ChannelTimelineRow = memo(function ChannelTimelineRow(props: ChannelTimelineRowProps) {
  const ctx = use(ChannelTimelineRowContext);
  if (!ctx) return null;
  const { row, searchMatch } = props;
  const botName = (id: string) => ctx.botsById.get(id)?.name ?? id;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-0.5">
      <div
        id={`channel-row-${row.key}`}
        tabIndex={-1}
        data-search-match={searchMatch}
        className={cn(
          "-mx-2 rounded-xl px-2 outline-none transition-colors",
          searchMatch === "active"
            ? "bg-primary/10 ring-1 ring-primary/50"
            : searchMatch === "match"
              ? "bg-primary/5"
              : undefined,
        )}
      >
        {props.showUnreadDivider ? <UnreadDivider /> : null}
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
                  {...botLook(ctx.environmentId, ctx.bots, agentId)}
                  className="size-4 text-3xs"
                />
                <span className="font-medium text-foreground">{botName(agentId)}</span>
              </Fragment>
            ))}
          </p>
        ) : row.kind === "routine-group" ? (
          <RoutineRunGroup
            items={row.items}
            statusLabel={ctx.statusLabel}
            timestampFormat={ctx.timestampFormat}
            forceExpanded={props.forceExpanded}
          />
        ) : row.kind === "routine" ? (
          <details className="mx-auto w-fit max-w-full py-1 text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              <span className="me-2 font-medium text-foreground">{row.entry.author.name}</span>
              <Badge size="sm" variant={runStatusVariant(row.status)}>
                {ctx.statusLabel(row.status)}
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
            environmentId={ctx.environmentId}
            entry={row.entry}
            bot={ctx.botsById.get(row.entry.author.id)}
          />
        ) : row.kind === "commentary" ? (
          <Commentary entry={row.entry} hue={ctx.botsById.get(row.entry.author.id)?.avatarHue} />
        ) : (
          <MessageRow
            canAdmin={ctx.canAdmin}
            canSend={ctx.canSend}
            canDeleteMessage={ctx.canDeleteMessage}
            environmentId={ctx.environmentId}
            windowsDrivePaths={ctx.windowsDrivePaths}
            entry={row.entry}
            continued={row.continued}
            quoted={props.quoted}
            bot={ctx.botsById.get(row.entry.author.id)}
            bots={ctx.bots}
            botsById={ctx.botsById}
            timestampFormat={ctx.timestampFormat}
            archived={ctx.archived}
            decisionRoute={props.decisionRoute}
            pendingDecision={props.pendingDecision}
            pendingSending={props.pendingSending}
            forceExpanded={props.forceExpanded}
            onCollapseMessage={ctx.onCollapseMessage}
            onOpenBotDm={ctx.onOpenBotDm}
            actions={ctx.actions}
          />
        )}
        {props.waitNodes}
      </div>
    </div>
  );
}, areChannelTimelineRowPropsEqual);

export const ChannelTimeline = memo(function ChannelTimeline(props: ChannelTimelineProps) {
  useSelectionCopy();
  const { rows, bots, environmentId } = props;
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canSend = useAtomValue(
    serverEnvironment.sendOpenBotChannelMessage.permissionAtom(environmentId),
  );
  const canDeleteMessage = useAtomValue(
    serverEnvironment.deleteOpenBotChannelMessage.permissionAtom(environmentId),
  );
  const windowsDrivePaths = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { open: openBotDm } = useBotDirectMessages();
  const statusLabel = useRunStatusLabel();
  const handleOpenBotDm = useStableCallback((targetBot: OpenBotBot) => {
    void openBotDm(environmentId, targetBot);
  });

  // Built after the last hook so React Compiler can memoize lookups and row context cleanly.
  const displayRows = foldConsecutiveRoutineRuns(rows, props.unreadFromId);
  const botsById = new Map(bots.map((bot) => [bot.id, bot]));
  const messagesById = new Map(props.messages.map((entry) => [entry.id, entry]));
  const rowContext: ChannelTimelineRowContextValue = {
    environmentId,
    windowsDrivePaths,
    archived: props.archived,
    canAdmin,
    canSend,
    canDeleteMessage,
    bots,
    botsById,
    timestampFormat,
    statusLabel,
    actions: props.actions,
    onOpenBotDm: handleOpenBotDm,
    onCollapseMessage: props.onCollapseMessage,
  };

  const renderItem = ({ item: row }: { item: DisplayChannelRow }) => {
    const isRoutineGroup = row.kind === "routine-group";
    const groupHasActiveMatch =
      isRoutineGroup && row.items.some((item) => props.activeSearchMatchId === item.key);
    const groupHasSearchMatch =
      isRoutineGroup && row.items.some((item) => props.searchMatchIds?.has(item.key) === true);
    const isActiveSearchMatch = props.activeSearchMatchId === row.key || groupHasActiveMatch;
    const isSearchMatch =
      isActiveSearchMatch || props.searchMatchIds?.has(row.key) === true || groupHasSearchMatch;
    const searchMatch = isActiveSearchMatch ? "active" : isSearchMatch ? "match" : undefined;
    const isMessage = row.kind === "message";
    const quoted =
      isMessage && row.entry.message.replyToMessageId != null
        ? messagesById.get(row.entry.message.replyToMessageId)
        : undefined;
    return (
      <ChannelTimelineRow
        row={row}
        quoted={quoted}
        showUnreadDivider={row.kind !== "day" && row.key === props.unreadFromId}
        searchMatch={searchMatch}
        decisionRoute={
          isMessage ? (row.entry.decisionRoute ?? props.decisionRoutes?.[row.entry.id]) : undefined
        }
        pendingDecision={isMessage && props.pendingDecisionIds?.has(row.entry.id) === true}
        pendingSending={isMessage && props.pendingSendingIds?.has(row.entry.id) === true}
        forceExpanded={
          (isMessage && props.expandedMessageIds?.has(row.entry.id) === true) ||
          groupHasActiveMatch ||
          groupHasSearchMatch
        }
        waitNodes={props.waits.get(row.key)}
      />
    );
  };

  const listExtraData = {
    unreadFromId: props.unreadFromId,
    searchMatchIds: props.searchMatchIds,
    activeSearchMatchId: props.activeSearchMatchId,
    expandedMessageIds: props.expandedMessageIds,
    pendingDecisionIds: props.pendingDecisionIds,
    pendingSendingIds: props.pendingSendingIds,
    decisionRoutes: props.decisionRoutes,
    waits: props.waits,
    rowContext,
  };

  return (
    <ChannelTimelineRowContext value={rowContext}>
      <LegendList<DisplayChannelRow>
        {...(props.listRef ? { ref: props.listRef } : {})}
        data={displayRows}
        extraData={listExtraData}
        keyExtractor={channelRowKeyExtractor}
        getItemType={channelRowItemType}
        itemsAreEqual={channelRowsEqual}
        renderItem={renderItem}
        estimatedItemSize={96}
        drawDistance={600}
        recycleItems={false}
        initialScrollAtEnd={props.initialScrollAtEnd ?? true}
        maintainScrollAtEnd={props.maintainScrollAtEnd ?? true}
        maintainVisibleContentPosition={props.maintainVisibleContentPosition ?? true}
        {...(props.onScroll ? { onScroll: props.onScroll } : {})}
        {...(props.onLoad ? { onLoad: props.onLoad } : {})}
        {...(props.onLayout ? { onLayout: props.onLayout } : {})}
        // LegendList defaults this to true and writes inline overflowX: "auto", overriding overflow-x-hidden.
        showsHorizontalScrollIndicator={false}
        data-assistant-citation-viewport="true"
        className="min-h-0 flex-1 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]"
        contentContainerClassName="pb-3.5"
        ListHeaderComponent={props.listHeader}
      />
    </ChannelTimelineRowContext>
  );
});

function RoutineRunGroup({
  items,
  statusLabel,
  timestampFormat,
  forceExpanded,
}: {
  readonly items: ReadonlyArray<RoutineChannelRow>;
  readonly statusLabel: (status: OpenBotChannelRoutineRunStatus) => string;
  readonly timestampFormat: TimestampFormat;
  readonly forceExpanded: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const open = expanded || forceExpanded;
  const latest = items[items.length - 1]!;
  const latestTime = formatShortTimestamp(latest.entry.message.createdAt, timestampFormat);
  const failedCount = items.filter((item) => item.status === "failed").length;

  return (
    <div className="mx-auto my-1 w-full max-w-xl rounded-lg border border-border/60 bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 rounded-md text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
        />
        <LayersIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="font-medium text-foreground">
          <T>
            <Plural
              n={items.length}
              one={
                <>
                  <Var>{items.length}</Var> routine run
                </>
              }
            >
              <Var>{items.length}</Var> consecutive routine runs
            </Plural>
          </T>
        </span>
        {failedCount > 0 ? (
          <Badge size="sm" variant="error">
            <T>
              <Var>{failedCount}</Var> failed
            </T>
          </Badge>
        ) : (
          <Badge size="sm" variant={runStatusVariant(latest.status)}>
            {statusLabel(latest.status)}
          </Badge>
        )}
        <time dateTime={latest.entry.message.createdAt} className="ms-auto shrink-0 tabular-nums">
          {latestTime}
        </time>
      </button>
      {open ? (
        <div className="mt-2 space-y-1.5 border-t border-border/50 pt-2">
          {items.map((item) => (
            <details
              key={item.key}
              id={`channel-row-${item.key}`}
              className="rounded-md bg-background/60 px-2.5 py-1.5"
            >
              <summary className="flex cursor-pointer items-center gap-2">
                <span className="font-medium text-foreground">{item.entry.author.name}</span>
                <Badge size="sm" variant={runStatusVariant(item.status)}>
                  {statusLabel(item.status)}
                </Badge>
                <time
                  dateTime={item.entry.message.createdAt}
                  className="ms-auto shrink-0 tabular-nums"
                >
                  {formatShortTimestamp(item.entry.message.createdAt, timestampFormat)}
                </time>
              </summary>
              <p className="mt-1 whitespace-pre-wrap text-foreground/90">
                {expandChatTagReferences(item.entry.message.text)}
              </p>
            </details>
          ))}
        </div>
      ) : null}
    </div>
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
  botsById,
}: {
  readonly route: OpenBotChannelDecisionRoute;
  readonly botsById: ReadonlyMap<string, OpenBotBot>;
}) {
  const names =
    route.targetBotNames.length > 0
      ? route.targetBotNames
      : route.targetBotIds.map((id) => botsById.get(id)?.name ?? id);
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
  readonly windowsDrivePaths: boolean | undefined;
  readonly entry: OpenBotChannelMessage;
  readonly continued: boolean;
  readonly quoted: OpenBotChannelMessage | undefined;
  readonly bot: OpenBotBot | undefined;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly botsById: ReadonlyMap<string, OpenBotBot>;
  readonly timestampFormat: TimestampFormat;
  readonly archived: boolean;
  readonly decisionRoute: OpenBotChannelDecisionRoute | undefined;
  readonly pendingDecision: boolean;
  readonly pendingSending: boolean;
  readonly forceExpanded?: boolean | undefined;
  readonly onCollapseMessage?: ((messageId: string) => void) | undefined;
  readonly onOpenBotDm: (bot: OpenBotBot) => void;
  readonly actions: ChannelTimelineActions;
}) {
  const gt = useGT();
  const compactActions = useOpenBotCompactMessageActions();
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Copied` }),
  });
  const [expanded, setExpanded] = useState(true);
  const [reactionOpen, setReactionOpen] = useState(false);
  const { entry, continued, bot, quoted, timestampFormat } = props;
  const marksKey = channelMarksKey(props.environmentId, entry.channelId);
  const currentReaction = useChannelMessageMarksStore(
    (state) => state.byChannelKey[marksKey]?.reactions[entry.id] ?? null,
  );
  const messageReactions = useChannelMessageMarksStore(
    (state) => state.byChannelKey[marksKey]?.reactionsByMessage[entry.id] ?? null,
  );
  const isPinned = useChannelMessageMarksStore(
    (state) => state.byChannelKey[marksKey]?.pins[entry.id] !== undefined,
  );
  const toggleReaction = useChannelMessageMarksStore((state) => state.toggleReaction);
  const setPinned = useChannelMessageMarksStore((state) => state.setPinned);
  const hydrateChannelMarks = useChannelMessageMarksStore((state) => state.hydrateFromServer);
  const restoreChannelMarks = useChannelMessageMarksStore((state) => state.restoreEntry);
  const saveChannelMessageMark = useAtomCommand(serverEnvironment.openbotChannelMessageMark, {
    reportFailure: false,
  });
  const message = entry.message;
  const own = isOwnOpenBotMessage(entry);
  const isPending = props.pendingDecision || props.pendingSending;
  const text = expandChatTagReferences(message.text);
  const copyText = channelMessageCopyText(message.text);
  const time = formatShortTimestamp(message.createdAt, timestampFormat);
  const streaming = message.status === "streaming";
  const parsedCards = !own && !streaming ? parseOpenBotMessageCards(text) : { text, cards: [] };
  const toolResultCards =
    !own && !streaming && parsedCards.cards.length === 0
      ? extractOpenBotCardsFromToolResults([message.text])
      : [];
  const trimmedRawText = message.text.trim();
  const rawWasStructuredCardJson =
    toolResultCards.length > 0 &&
    (trimmedRawText.startsWith("{") || trimmedRawText.startsWith("["));
  const htmlAttachmentCards: OpenBotChatCardPayload[] =
    !own && !streaming && message.attachments
      ? message.attachments
          .filter(
            (attachment) =>
              attachment.previewUrl &&
              (attachment.mimeType === "text/html" ||
                attachment.name.toLowerCase().endsWith(".html")),
          )
          .map((attachment) => ({
            kind: "chat-visual" as const,
            title: attachment.name,
            src: attachment.previewUrl!,
          }))
      : [];
  const allMessageCards = [...parsedCards.cards, ...toolResultCards, ...htmlAttachmentCards];
  const renderedAgentText = rawWasStructuredCardJson ? "" : parsedCards.text;
  const canReply = !props.archived && props.canSend;
  const handleCardReply =
    canReply && props.actions.onSendReply
      ? (replyText: string) => props.actions.onSendReply!(replyText, entry.id)
      : undefined;
  const { cardProps, sidePanel } = useOpenBotMessageCardHandlers({
    environmentId: props.environmentId,
    botId: entry.author.kind === "agent" ? entry.author.id : null,
    onReply: handleCardReply,
    onInsertQuote: canReply ? props.actions.onInsertQuote : undefined,
  });
  const collapsible =
    entry.author.kind === "agent" && !streaming && isLongChannelMessage(renderedAgentText);
  const isExpanded = expanded || props.forceExpanded === true;
  const collapsed = collapsible && !isExpanded;
  const canDelete =
    !props.archived && !streaming && (own || props.canAdmin) && props.canDeleteMessage;
  const canJumpToBotDm = entry.author.kind === "agent" && bot !== undefined;

  const canReactOrPin = !props.archived && !streaming && props.canSend;
  const canMarkUnread = !props.archived && !streaming && props.actions.onMarkUnread !== undefined;
  const canSendToChannel =
    !props.archived &&
    !streaming &&
    copyText.length > 0 &&
    props.actions.onSendToChannel !== undefined;
  const handleTogglePin = async () => {
    if (!canReactOrPin) return;
    const nextPinned = !isPinned;
    const previous = setPinned(
      props.environmentId,
      entry.channelId,
      nextPinned
        ? {
            messageId: entry.id,
            authorName: entry.author.name,
            text: copyText.slice(0, 240),
            pinnedAt: new Date().toISOString(),
          }
        : null,
      entry.id,
    );
    const result = await saveChannelMessageMark({
      environmentId: props.environmentId,
      input: {
        channelId: entry.channelId,
        messageId: entry.id,
        change: {
          _tag: "pin",
          pinned: nextPinned,
          ...(nextPinned ? { authorName: entry.author.name, text: copyText.slice(0, 240) } : {}),
        },
      },
    });
    if (result._tag === "Success") {
      hydrateChannelMarks(props.environmentId, entry.channelId, result.value);
      return;
    }
    restoreChannelMarks(props.environmentId, entry.channelId, previous);
    toastManager.add({
      type: "error",
      title: nextPinned ? gt`Could not pin message` : gt`Could not unpin message`,
    });
  };
  const handlePickReaction = async (emoji: string) => {
    if (!canReactOrPin) return;
    setReactionOpen(false);
    const nextEmoji = currentReaction === emoji ? null : emoji;
    const previous = toggleReaction(props.environmentId, entry.channelId, entry.id, nextEmoji);
    const result = await saveChannelMessageMark({
      environmentId: props.environmentId,
      input: {
        channelId: entry.channelId,
        messageId: entry.id,
        change: {
          _tag: "reaction",
          emoji: nextEmoji,
        },
      },
    });
    if (result._tag === "Success") {
      hydrateChannelMarks(props.environmentId, entry.channelId, result.value);
      return;
    }
    restoreChannelMarks(props.environmentId, entry.channelId, previous);
    toastManager.add({ type: "error", title: gt`Could not update reaction` });
  };

  const showMessageContextMenu = async (event: MouseEvent) => {
    if (event.defaultPrevented || isPending) return;
    const api = readLocalApi();
    if (!api) return;
    const items: ContextMenuItem<
      "reply" | "pin" | "mark-unread" | "send-to-channel" | "copy" | "open-dm" | "delete"
    >[] = [];
    if (canReply) {
      items.push({ id: "reply", label: gt`Reply`, icon: "message-square-plus" });
    }
    if (canReactOrPin) {
      items.push({
        id: "pin",
        label: isPinned ? gt`Unpin message` : gt`Pin message`,
        icon: "pin",
      });
    }
    if (canMarkUnread) {
      items.push({ id: "mark-unread", label: gt`Mark unread from here`, icon: "mail" });
    }
    if (canSendToChannel) {
      items.push({ id: "send-to-channel", label: gt`Send to channel`, icon: "hash" });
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
      case "pin":
        void handleTogglePin();
        return;
      case "mark-unread":
        props.actions.onMarkUnread?.(entry);
        return;
      case "send-to-channel":
        props.actions.onSendToChannel?.(copyText);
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

  const reactionPopover = canReactOrPin ? (
    <Popover open={reactionOpen} onOpenChange={setReactionOpen}>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`React to message`}
            title={gt`React to message`}
          />
        }
      >
        <SmilePlusIcon aria-hidden />
      </PopoverTrigger>
      <PopoverPopup className="w-fit">
        <PopoverTitle className="sr-only">
          <T>React to message</T>
        </PopoverTitle>
        <div className="grid grid-cols-7 gap-1">
          {OPENBOT_MESSAGE_REACTIONS.map((emoji) => (
            <Button
              key={emoji}
              size="icon-sm"
              variant={currentReaction === emoji ? "secondary" : "ghost"}
              aria-pressed={currentReaction === emoji}
              aria-label={gt`React with ${{ emoji }}`}
              onClick={() => void handlePickReaction(emoji)}
            >
              {emoji}
            </Button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  ) : null;

  const hasSecondaryMenuItems = canReactOrPin || canMarkUnread || canSendToChannel || canDelete;

  const tools = isPending ? null : (
    <div
      data-compact-message-actions={compactActions ? "true" : "false"}
      className={cn(
        "flex items-center gap-0.5 transition-opacity",
        compactActions
          ? "opacity-0 group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100"
          : "opacity-100",
      )}
    >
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
      {compactActions ? (
        <>
          {reactionPopover}
          {entry.author.kind == "agent" && !streaming && message.text.trim().length > 0 ? (
            <ReadAloudButton
              id={channelReadAloudId(entry)}
              text={message.text}
              environmentId={props.environmentId}
              windowsDrivePaths={props.windowsDrivePaths}
            />
          ) : null}
          {copyText.length > 0 ? (
            <MessageCopyButton text={copyText} size="icon-xs" variant="ghost" />
          ) : null}
          {hasSecondaryMenuItems ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`More message actions`}
                    title={gt`More message actions`}
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align={own ? "end" : "start"}>
                {canReactOrPin ? (
                  <MenuItem onClick={() => void handleTogglePin()}>
                    {isPinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
                    {isPinned ? <T>Unpin message</T> : <T>Pin message</T>}
                  </MenuItem>
                ) : null}
                {canMarkUnread ? (
                  <MenuItem onClick={() => props.actions.onMarkUnread?.(entry)}>
                    <MailIcon aria-hidden />
                    <T>Mark unread from here</T>
                  </MenuItem>
                ) : null}
                {canSendToChannel ? (
                  <MenuItem onClick={() => props.actions.onSendToChannel?.(copyText)}>
                    <HashIcon aria-hidden />
                    <T>Send to channel</T>
                  </MenuItem>
                ) : null}
                {canDelete ? (
                  <>
                    <MenuSeparator />
                    <MenuItem variant="destructive" onClick={() => props.actions.onDelete(entry)}>
                      <Trash2Icon aria-hidden />
                      <T>Delete message</T>
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
        </>
      ) : (
        <>
          {canReactOrPin ? (
            <Button
              size="icon-xs"
              variant={isPinned ? "secondary" : "ghost"}
              aria-pressed={isPinned}
              aria-label={isPinned ? gt`Unpin message` : gt`Pin message`}
              title={isPinned ? gt`Unpin message` : gt`Pin message`}
              onClick={() => void handleTogglePin()}
            >
              {isPinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
            </Button>
          ) : null}
          {reactionPopover}
          {canMarkUnread ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Mark unread from here`}
              title={gt`Mark unread from here`}
              onClick={() => props.actions.onMarkUnread?.(entry)}
            >
              <MailIcon aria-hidden />
            </Button>
          ) : null}
          {canSendToChannel ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Send to channel`}
              title={gt`Send to channel`}
              onClick={() => props.actions.onSendToChannel?.(copyText)}
            >
              <HashIcon aria-hidden />
            </Button>
          ) : null}
          {entry.author.kind == "agent" && !streaming && message.text.trim().length > 0 ? (
            <ReadAloudButton
              id={channelReadAloudId(entry)}
              text={message.text}
              environmentId={props.environmentId}
              windowsDrivePaths={props.windowsDrivePaths}
            />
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
        </>
      )}
    </div>
  );
  const reactionEntries: ReadonlyArray<readonly [string, number]> = (() => {
    if (messageReactions && Object.keys(messageReactions).length > 0) {
      return Object.entries(messageReactions)
        .filter(([, members]) => members.length > 0)
        .map(([emoji, members]) => [emoji, members.length] as const);
    }
    return currentReaction !== null ? [[currentReaction, 1] as const] : [];
  })();

  const marks =
    !isPending && (isPinned || reactionEntries.length > 0) ? (
      <div
        className={cn("mt-1 flex flex-wrap items-center gap-1", own && "justify-end")}
        data-channel-message-marks="true"
      >
        {isPinned ? (
          <Badge variant="secondary" size="sm">
            <PinIcon aria-hidden />
            <T>Pinned</T>
          </Badge>
        ) : null}
        {reactionEntries.map(([emoji, count]) => {
          const isViewerReaction = currentReaction === emoji;
          return canReactOrPin ? (
            <Button
              key={emoji}
              type="button"
              size="xs-pill"
              variant={isViewerReaction ? "secondary" : "outline"}
              aria-pressed={isViewerReaction}
              aria-label={
                isViewerReaction ? gt`Remove ${{ emoji }} reaction` : gt`Add ${{ emoji }} reaction`
              }
              onClick={() => void handlePickReaction(emoji)}
            >
              <span aria-hidden>{emoji}</span>
              <span className="tabular-nums">{count}</span>
            </Button>
          ) : (
            <Badge
              key={emoji}
              variant={isViewerReaction ? "secondary" : "outline"}
              size="sm"
              role="img"
              aria-label={gt`${{ emoji }} reaction`}
            >
              <span aria-hidden>{emoji}</span>
              <span className="tabular-nums">{count}</span>
            </Badge>
          );
        })}
      </div>
    ) : null;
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
        {marks}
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
            <DecisionRoutePill route={props.decisionRoute} botsById={props.botsById} />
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
            <DecisionRoutePill route={props.decisionRoute} botsById={props.botsById} />
          </div>
        ) : null}
        {renderedAgentText.trim().length > 0 ? (
          <div className={cn(collapsed && "relative max-h-72 overflow-hidden")}>
            <div
              data-assistant-citation-source={entry.id}
              data-assistant-citation-environment={props.environmentId}
              data-assistant-citation-thread={channelCitationThreadId(entry.channelId)}
            >
              <ChatMarkdown
                text={renderedAgentText}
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
        ) : null}
        {allMessageCards.length > 0 ? (
          <OpenBotMessageCards
            environmentId={props.environmentId}
            messageId={entry.id}
            cards={allMessageCards}
            botId={entry.author.kind === "agent" ? entry.author.id : null}
            agentName={entry.author.kind === "agent" ? entry.author.name : null}
            channelId={entry.channelId}
            {...cardProps}
          />
        ) : null}
        {sidePanel}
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
                  if (props.forceExpanded) props.onCollapseMessage?.(entry.id);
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
        {marks}
        <div className="flex min-h-6 items-center gap-2">
          {status}
          {tools}
          {!compactActions && continued ? (
            <time
              dateTime={message.createdAt}
              className="text-xs text-muted-foreground tabular-nums"
            >
              {time}
            </time>
          ) : null}
        </div>
      </div>
    </div>
  );
}
