import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { openBotChannelReadAll } from "@t3tools/contracts/openbotChannels";
import { useEnvironmentScope } from "../../state/session";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { useNavigate, useParams } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, HashIcon, PinIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type MouseEvent, useState } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { useChannelActivityStatus } from "../../state/botActivitySummary";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { ChannelAvatar } from "../channels/ChannelAvatar";
import { openChannelDialog, useChannelLifecycle } from "../channels/ChannelDialog";
import { openChannelSettings } from "../channels/channelSettingsStore";
import { Button } from "../ui/button";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { sidebarDropIndicator } from "./useOpenBotSidebarDrag";
import { useBotLayoutMenu } from "./useBotLayoutMenu";
import { useBotsSidebarStore } from "./botsSidebarStore";
import { ExternalBridgeBadges } from "./ExternalBridgeBadges";

export interface ListedChannel {
  readonly dragProps?: React.HTMLAttributes<HTMLElement>;
  readonly siblings?: readonly string[] | undefined;
  readonly itemKey: string;
  readonly environment: OpenBotEnvironment;
  readonly channel: OpenBotChannelSummary;
  readonly bots: ReadonlyArray<OpenBotBot>;
}

/** Channels of the shown environments (not inside a folder), with deleted ones folded below. */
export function SidebarChannels(props: {
  readonly rootDrop: React.HTMLAttributes<HTMLElement>;
  readonly live: ReadonlyArray<ListedChannel>;
  readonly archived: ReadonlyArray<ListedChannel>;
  readonly failures: ReadonlyArray<{
    readonly environment: OpenBotEnvironment;
    readonly message: string;
  }>;
  readonly loading: boolean;
  readonly createIn: OpenBotEnvironment | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(true);
  const [deletedOpen, setDeletedOpen] = useState(false);

  return (
    <SidebarGroup>
      <div className="group/channels flex items-center gap-1">
        <button
          type="button"
          {...props.rootDrop}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="data-[bot-drop=into]:bg-accent flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
          <HashIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">
            <T>Channels</T>
          </span>
          <span className="text-xs tabular-nums">{props.live.length}</span>
        </button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`New channel`}
          disabled={props.createIn === undefined}
          onClick={() => {
            if (props.createIn) openChannelDialog(props.createIn.environmentId);
          }}
        >
          <PlusIcon aria-hidden />
        </Button>
      </div>
      {expanded ? (
        <>
          {props.failures.map(({ environment, message }) => (
            <p key={environment.environmentId} className="px-2 py-1 text-xs text-destructive">
              {environment.label}: {message}
            </p>
          ))}
          {props.live.length === 0 && props.failures.length === 0 ? (
            <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
              {props.loading ? (
                <T>Loading channels…</T>
              ) : (
                <T>No channels yet. A channel puts several bots in one room.</T>
              )}
            </p>
          ) : (
            <ul className="mt-1 flex flex-col gap-0.5">
              {props.live.map((entry) => (
                <ChannelRow
                  key={`${entry.environment.environmentId}:${entry.channel.id}`}
                  {...entry}
                />
              ))}
            </ul>
          )}
          {props.archived.length > 0 ? (
            <div className="mt-2">
              <button
                type="button"
                aria-expanded={deletedOpen}
                onClick={() => setDeletedOpen((value) => !value)}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-xs text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    "size-3 shrink-0 transition-transform",
                    !deletedOpen && "-rotate-90",
                  )}
                />
                <Trash2Icon aria-hidden className="size-3 shrink-0" />
                <span className="min-w-0 flex-1 truncate text-left">
                  <T>Deleted channels</T>
                </span>
                <span className="tabular-nums">{props.archived.length}</span>
              </button>
              {deletedOpen ? (
                <ul className="mt-0.5 flex flex-col gap-0.5">
                  {props.archived.map((entry) => (
                    <ChannelRow
                      key={`${entry.environment.environmentId}:${entry.channel.id}`}
                      {...entry}
                    />
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
    </SidebarGroup>
  );
}

export function ChannelRow({
  environment,
  channel,
  bots,
  itemKey,
  siblings,
  dragProps,
}: ListedChannel) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const lifecycle = useChannelLifecycle();
  const markRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead, {
    reportFailure: false,
  });
  const environmentId: EnvironmentId = environment.environmentId;
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const layoutMenu = useBotLayoutMenu(environment, itemKey, false, siblings);
  const legacyUnread = useBotsSidebarStore((state) => state.unreadKeys.includes(itemKey));
  const manuallyUnread = channel.manualUnreadToken !== undefined || legacyUnread;
  const clearUnread = useBotsSidebarStore((state) => state.clearUnread);

  const params = useParams({ strict: false });
  const active = params.environmentId === environmentId && params.channelId === channel.id;
  const unread = channel.unreadCount;
  const hasUnread = unread > 0 || manuallyUnread;
  const activityStatus = useChannelActivityStatus(itemKey);
  const needsAttention = channel.archived ? null : (activityStatus?.needsAttention ?? null);
  const attentionBotName = activityStatus?.attentionBotName ?? null;

  const open = () => {
    clearUnread(itemKey);
    if (active && channel.manualUnreadToken !== undefined)
      void markRead({ environmentId, input: openBotChannelReadAll(channel) });
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId, channelId: channel.id },
    });
  };

  const showMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api || (channel.archived && !canAdmin)) return;
    const items: ContextMenuItem[] = channel.archived
      ? [
          { id: "restore", label: gt`Restore channel`, icon: "refresh-cw" },
          {
            id: "remove",
            label: gt`Delete for good`,
            icon: "trash",
            destructive: true,
            separatorBefore: true,
          },
        ]
      : [
          { id: "new", label: gt`New channel`, icon: "hash" },
          ...layoutMenu.menuItems(),
          { id: "edit", label: gt`Edit channel`, icon: "pencil" },
          hasUnread
            ? { id: "mark-read", label: gt`Mark read`, icon: "check-check" }
            : { id: "mark-unread", label: gt`Mark unread`, icon: "circle-dot" },
          ...(canAdmin
            ? [
                {
                  id: "archive",
                  label: gt`Delete channel`,
                  disabled: channel.activeTasks > 0,
                  icon: "trash" as const,
                  destructive: true,
                  separatorBefore: true,
                },
              ]
            : []),
        ];
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        items,
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure" || clicked.value === null) return;
    const choice = clicked.value;
    switch (choice) {
      case "new":
        return openChannelDialog(environmentId);
      case "edit":
        open();
        return openChannelSettings(environmentId, channel.id);
      case "mark-read":
        clearUnread(itemKey);
        if (unread > 0 || channel.manualUnreadToken !== undefined) {
          void markRead({
            environmentId,
            input: openBotChannelReadAll(channel),
          });
        }
        return;
      case "mark-unread":
        return void markRead({ environmentId, input: { channelId: channel.id, markUnread: true } });
      case "archive":
        return void lifecycle.archive(environmentId, channel);
      case "restore":
        return void lifecycle.restore(environmentId, channel);
      case "remove":
        return void lifecycle.removeForever(environmentId, channel);
      default:
        return layoutMenu.select(choice);
    }
  };

  const last = channel.lastMessage;
  const lastText = last
    ? `${last.authorName}: ${expandChatTagReferences(last.text)}`
    : gt`No messages yet`;
  const attentionLabel =
    needsAttention === "approval"
      ? attentionBotName
        ? gt`${{ bot: attentionBotName }} needs approval`
        : gt`Needs approval`
      : needsAttention === "input"
        ? attentionBotName
          ? gt`${{ bot: attentionBotName }} needs input`
          : gt`Needs input`
        : needsAttention === "failed"
          ? attentionBotName
            ? gt`${{ bot: attentionBotName }} failed`
            : gt`Failed`
          : null;
  const preview =
    attentionLabel ?? (channel.activeTasks > 0 ? gt`Working · ${{ preview: lastText }}` : lastText);
  const time = formatCompactRelativeTime(last?.at ?? channel.createdAt, m);
  const avatarStatusDotClass =
    needsAttention === "approval" || needsAttention === "input"
      ? "bg-warning"
      : needsAttention === "failed"
        ? "bg-destructive"
        : channel.activeTasks > 0
          ? "bg-success"
          : null;

  return (
    <li {...dragProps} className={sidebarDropIndicator}>
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={open}
        onContextMenu={(event) => void showMenu(event)}
        onKeyDown={openContextMenuFromKeyboard}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          active ? "bg-background shadow-xs/5 dark:bg-input/40" : "hover:bg-sidebar-row-hover",
          channel.archived && "opacity-70",
        )}
      >
        <span className="relative shrink-0">
          <ChannelAvatar environmentId={environmentId} channel={channel} bots={bots} />
          {avatarStatusDotClass ? (
            <span
              aria-hidden
              className={cn(
                "absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-sidebar",
                avatarStatusDotClass,
              )}
            />
          ) : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              dir="auto"
              className={cn(
                "max-w-full shrink-0 truncate text-sm text-sidebar-foreground",
                hasUnread || needsAttention !== null ? "font-semibold" : "font-medium",
              )}
            >
              {channel.name}
            </span>
            {!channel.archived && layoutMenu.showFolderPin ? (
              <PinIcon aria-label={gt`Pinned`} className="size-3 shrink-0 text-muted-foreground" />
            ) : null}
            {channel.title.length > 0 ? (
              <span className="min-w-0 truncate rounded-md bg-muted px-1.5 py-px text-xs text-muted-foreground">
                {channel.title}
              </span>
            ) : null}
            <ExternalBridgeBadges environmentId={environmentId} channelId={channel.id} compact />
            <span className="ms-auto shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
              {time}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              dir="auto"
              className={cn(
                "min-w-0 flex-1 truncate text-xs",
                needsAttention === "approval" || needsAttention === "input"
                  ? "font-medium text-warning-foreground"
                  : needsAttention === "failed"
                    ? "font-medium text-destructive-foreground"
                    : "text-sidebar-muted-foreground",
              )}
            >
              {preview}
            </span>
            {needsAttention === "approval" || needsAttention === "input" ? (
              <span
                aria-label={attentionLabel ?? undefined}
                className="size-2 shrink-0 rounded-full bg-warning"
              />
            ) : needsAttention === "failed" ? (
              <span
                aria-label={attentionLabel ?? undefined}
                className="size-2 shrink-0 rounded-full bg-destructive"
              />
            ) : null}
            {unread > 0 ? (
              <span className="shrink-0 rounded-full bg-primary px-1.5 text-3xs leading-4 font-semibold text-primary-foreground tabular-nums">
                <span className="sr-only">
                  <T>Unread messages:</T>{" "}
                </span>
                {unread > 99 ? "99+" : unread}
              </span>
            ) : manuallyUnread && needsAttention === null ? (
              <span aria-label={gt`Unread`} className="size-2 shrink-0 rounded-full bg-primary" />
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}
