import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotBot, OpenBotChannelSummary } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, HashIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type MouseEvent, useState } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { formatRelativeTime } from "../../timestampFormat";
import { ChannelAvatar } from "../channels/ChannelAvatar";
import { openChannelDialog, useChannelLifecycle } from "../channels/ChannelDialog";
import { openChannelSettings } from "../channels/channelSettingsStore";
import { sortChannels } from "../channels/channelPresentation";
import { Button } from "../ui/button";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";

interface ListedChannel {
  readonly environment: OpenBotEnvironment;
  readonly channel: OpenBotChannelSummary;
  readonly bots: ReadonlyArray<OpenBotBot>;
}

/** Channels of the shown environments, with the deleted ones folded away below. */
export function SidebarChannels(props: {
  readonly shown: ReadonlyArray<OpenBotEnvironment>;
  readonly createIn: OpenBotEnvironment | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useState(true);
  const [deletedOpen, setDeletedOpen] = useState(false);
  const listed: ListedChannel[] = props.shown.flatMap((environment) => {
    const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
    const channels = AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? [];
    return channels.map((channel) => ({ environment, channel, bots }));
  });
  const order = sortChannels(listed.map((entry) => entry.channel));
  const byChannel = new Map(listed.map((entry) => [entry.channel, entry]));
  const live = order.live.map((channel) => byChannel.get(channel)!);
  const archived = order.archived.map((channel) => byChannel.get(channel)!);
  const failures = props.shown.flatMap((environment) =>
    environment.channels._tag === "Failure"
      ? [
          {
            environment,
            message: formatEnvironmentQueryError(environment.channels.cause, messages),
          },
        ]
      : [],
  );
  const loading = props.shown.some((environment) => environment.channels._tag === "Initial");

  return (
    <SidebarGroup>
      <div className="group/channels flex items-center gap-1">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
          <HashIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">
            <T>Channels</T>
          </span>
          <span className="text-xs tabular-nums">{live.length}</span>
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
          {failures.map(({ environment, message }) => (
            <p key={environment.environmentId} className="px-2 py-1 text-xs text-destructive">
              {environment.label}: {message}
            </p>
          ))}
          {live.length === 0 && failures.length === 0 ? (
            <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
              {loading ? (
                <T>Loading channels…</T>
              ) : (
                <T>No channels yet. A channel puts several bots in one room.</T>
              )}
            </p>
          ) : (
            <ul className="mt-1 flex flex-col gap-0.5">
              {live.map((entry) => (
                <ChannelRow
                  key={`${entry.environment.environmentId}:${entry.channel.id}`}
                  {...entry}
                />
              ))}
            </ul>
          )}
          {archived.length > 0 ? (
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
                <span className="tabular-nums">{archived.length}</span>
              </button>
              {deletedOpen ? (
                <ul className="mt-0.5 flex flex-col gap-0.5">
                  {archived.map((entry) => (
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

function ChannelRow({ environment, channel, bots }: ListedChannel) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const lifecycle = useChannelLifecycle();
  const environmentId: EnvironmentId = environment.environmentId;
  const params = useParams({ strict: false });
  const active = params.environmentId === environmentId && params.channelId === channel.id;
  const open = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId, channelId: channel.id },
    });
  };
  const showMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const items = channel.archived
      ? [
          { id: "restore", label: gt`Restore channel`, icon: "refresh-cw" as const },
          {
            id: "remove",
            label: gt`Delete for good`,
            icon: "trash" as const,
            destructive: true,
            separatorBefore: true,
          },
        ]
      : [
          { id: "edit", label: gt`Edit channel`, icon: "pencil" as const },
          {
            id: "archive",
            label: gt`Delete channel`,
            icon: "trash" as const,
            destructive: true,
            separatorBefore: true,
          },
        ];
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        items,
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure") return;
    switch (clicked.value) {
      case "edit":
        open();
        return openChannelSettings(environmentId, channel.id);
      case "archive":
        return void lifecycle.archive(environmentId, channel);
      case "restore":
        return void lifecycle.restore(environmentId, channel);
      case "remove":
        return void lifecycle.removeForever(environmentId, channel);
    }
  };

  const last = channel.lastMessage;
  const lastText = last ? `${last.authorName}: ${last.text}` : gt`No messages yet`;
  const preview = channel.activeTasks > 0 ? gt`Working · ${{ preview: lastText }}` : lastText;
  const time = formatRelativeTime(last?.at ?? channel.createdAt)?.value ?? "";
  const unread = channel.unreadCount;

  return (
    <li>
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
          {channel.activeTasks > 0 ? (
            <span
              aria-hidden
              className="absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-sidebar bg-success"
            />
          ) : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              dir="auto"
              className={cn(
                "max-w-full shrink-0 truncate text-sm text-sidebar-foreground",
                unread > 0 ? "font-semibold" : "font-medium",
              )}
            >
              {channel.name}
            </span>
            {channel.title.length > 0 ? (
              <span className="min-w-0 truncate rounded-md bg-muted px-1.5 py-px text-xs text-muted-foreground">
                {channel.title}
              </span>
            ) : null}
            <span className="ms-auto shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
              {time}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              dir="auto"
              className="min-w-0 flex-1 truncate text-xs text-sidebar-muted-foreground"
            >
              {preview}
            </span>
            {unread > 0 ? (
              <span className="shrink-0 rounded-full bg-primary px-1.5 text-3xs leading-4 font-semibold text-primary-foreground tabular-nums">
                <span className="sr-only">
                  <T>Unread messages:</T>{" "}
                </span>
                {unread > 99 ? "99+" : unread}
              </span>
            ) : null}
          </span>
        </span>
      </button>
    </li>
  );
}
