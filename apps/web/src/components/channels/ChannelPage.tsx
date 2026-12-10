import { useAtomValue } from "@effect/atom-react";
import {
  type ChatAttachment,
  type EnvironmentId,
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  type OpenBotBot,
  type OpenBotChannelMessage,
  type OpenBotChannelPage,
  type OpenBotChannelTaskAction,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { CircleStopIcon, Settings2Icon, UsersRoundIcon } from "lucide-react";
import { Fragment, useEffect, useState } from "react";

import { isElectron } from "../../env";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ChannelAvatar } from "./ChannelAvatar";
import { ChannelComposer } from "./ChannelComposer";
import { reportChannelFailure, useChannelLifecycle, useEnvironmentBots } from "./ChannelDialog";
import { ChannelSettingsSheet } from "./ChannelSettingsSheet";
import { ChannelTimeline } from "./ChannelTimeline";
import { channelRows } from "./channelPresentation";
import { openChannelSettings, useChannelSettingsOpen } from "./channelSettingsStore";

export function ChannelPage(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}) {
  const { environmentId, channelId } = props;
  const messages = useMessages();
  const result = useAtomValue(
    serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
  );
  const page = AsyncResult.getOrElse(result, () => null);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {page ? (
        <ChannelView
          key={`${environmentId}:${channelId}`}
          environmentId={environmentId}
          page={page}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-background">
          <WorkspacePageHeader electron={isElectron} className="border-b border-border" />
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>
                {result._tag === "Failure" ? (
                  <T>Could not load the channel.</T>
                ) : (
                  <T>Loading channel…</T>
                )}
              </EmptyTitle>
              {result._tag === "Failure" ? (
                <EmptyDescription>
                  {formatEnvironmentQueryError(result.cause, messages)}
                </EmptyDescription>
              ) : null}
            </EmptyHeader>
          </Empty>
        </div>
      )}
    </SidebarInset>
  );
}

function ChannelView(props: {
  readonly environmentId: EnvironmentId;
  readonly page: OpenBotChannelPage;
}) {
  const gt = useGT();
  const { environmentId, page } = props;
  const channel = page.channel;
  const bots = useEnvironmentBots(environmentId);
  const listed = useOpenBotEnvironments().find((entry) => entry.environmentId === environmentId);
  const summary = (
    listed ? AsyncResult.getOrElse(listed.channels, () => null) : null
  )?.channels.find((entry) => entry.id === channel.id);
  const settingsOpen = useChannelSettingsOpen(environmentId, channel.id);
  const lifecycle = useChannelLifecycle();
  const send = useAtomCommand(serverEnvironment.sendOpenBotChannelMessage, {
    reportFailure: false,
  });
  const act = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, { reportFailure: false });
  const markRead = useAtomCommand(serverEnvironment.markOpenBotChannelRead);
  const readOlder = useAtomCommand(serverEnvironment.readOpenBotChannelOlder, {
    reportFailure: false,
  });
  const deleteMessage = useAtomCommand(serverEnvironment.deleteOpenBotChannelMessage, {
    reportFailure: false,
  });
  const [older, setOlder] = useState<{
    readonly messages: ReadonlyArray<OpenBotChannelMessage>;
    readonly cursor: number | null;
  } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [reply, setReply] = useState<OpenBotChannelMessage | null>(null);
  // The unread count when the channel opened marks where the divider goes; reading clears it.
  const [unreadAtOpen] = useState(() => summary?.unreadCount ?? 0);

  const liveIds = new Set(page.messages.map((entry) => entry.id));
  const allMessages = [
    ...(older?.messages.filter((entry) => !liveIds.has(entry.id)) ?? []),
    ...page.messages,
  ];
  const rows = channelRows(allMessages);
  const olderCursor = older ? older.cursor : page.olderCursor;
  const unreadFromId =
    unreadAtOpen > 0
      ? (rows
          .filter((row) => row.kind === "message" && row.entry.author.kind !== "member")
          .at(-unreadAtOpen)?.key ?? null)
      : null;
  const memberIds = channel.members.map((member) => member.agentId);
  const members = memberIds.flatMap((id) => bots.filter((bot) => bot.id === id));
  const lead = bots.find((bot) => bot.id === channel.leadAgentId);
  const nameOf = (id: string | null) =>
    id === null ? gt`A member` : (bots.find((bot) => bot.id === id)?.name ?? id);
  const unread = summary?.unreadCount ?? 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the person has seen the channel up to its newest message
  useEffect(() => {
    if (unread === 0 || page.throughSequence === 0) return;
    void markRead({
      environmentId,
      input: { channelId: channel.id, throughSequence: page.throughSequence },
    });
  }, [unread, page.throughSequence, environmentId, channel.id, markRead]);

  const loadOlder = async () => {
    if (olderCursor === null || loadingOlder) return;
    setLoadingOlder(true);
    const result = await readOlder({
      environmentId,
      input: { channelId: channel.id, beforeSequence: olderCursor },
    }).finally(() => setLoadingOlder(false));
    if (result._tag !== "Success") {
      return reportChannelFailure(gt`Could not load older messages.`, result);
    }
    setOlder((current) => ({
      messages: [...result.value.messages, ...(current?.messages ?? [])],
      cursor: result.value.olderCursor,
    }));
  };
  const onSend = async (text: string, attachments: ReadonlyArray<ChatAttachment>) => {
    const result = await send({
      environmentId,
      input: {
        channelId: channel.id,
        text,
        recipientAgentId: null,
        replyToMessageId: reply?.message.id ?? null,
        attachments,
      },
    });
    if (result._tag !== "Success") {
      reportChannelFailure(gt`Could not send the message.`, result);
      return false;
    }
    setReply(null);
    return true;
  };
  const onTask = async (
    taskId: string,
    action: OpenBotChannelTaskAction,
    recipientAgentId: string | null = null,
  ) => {
    const result = await act({
      environmentId,
      input: { channelId: channel.id, taskId, action, recipientAgentId },
    });
    reportChannelFailure(gt`The channel action failed.`, result);
  };
  const onDelete = async (entry: OpenBotChannelMessage) => {
    const result = await deleteMessage({
      environmentId,
      input: { channelId: channel.id, messageId: entry.message.id },
    });
    reportChannelFailure(gt`Could not delete the message.`, result);
  };

  const running = page.tasks.filter((task) => task.state === "running");
  const stopped = page.tasks.filter((task) => task.state === "paused");
  const working = [...new Set(running.flatMap((task) => task.ownerAgentId ?? []))];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <button
          type="button"
          onClick={() => openChannelSettings(environmentId, channel.id)}
          className="flex min-w-0 items-center gap-2.5 rounded-md text-start outline-none [-webkit-app-region:no-drag] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChannelAvatar
            environmentId={environmentId}
            channel={channel}
            bots={bots}
            className="size-7"
          />
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <h1 dir="auto" className="truncate text-sm font-semibold">
                {channel.name}
              </h1>
              {channel.title.length > 0 ? (
                <span className="min-w-0 truncate rounded-md bg-muted px-1.5 py-px text-xs text-muted-foreground">
                  {channel.title}
                </span>
              ) : null}
            </span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <UsersRoundIcon aria-hidden className="size-3" />
              {gt`${{ count: memberIds.length }} members`}
            </span>
          </span>
        </button>
        <div className="min-w-0 flex-1" />
        <div
          className="flex items-center gap-1 [-webkit-app-region:no-drag]"
          data-workspace-titlebar-controls
        >
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Channel settings`}
            onClick={() => openChannelSettings(environmentId, channel.id)}
          >
            <Settings2Icon aria-hidden />
          </Button>
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
        <div>
          {olderCursor !== null ? (
            <div className="flex justify-center pt-4">
              <Button
                size="xs"
                variant="outline"
                disabled={loadingOlder}
                onClick={() => void loadOlder()}
              >
                {page.olderCount !== undefined && older === null ? (
                  <T>
                    Load <Var>{page.olderCount}</Var> older messages
                  </T>
                ) : (
                  <T>Load older messages</T>
                )}
              </Button>
            </div>
          ) : null}
          {rows.length === 0 ? (
            <Empty className="my-16">
              <EmptyHeader>
                <EmptyMedia>
                  <ChannelAvatar
                    environmentId={environmentId}
                    channel={channel}
                    bots={bots}
                    className="size-14"
                  />
                </EmptyMedia>
                <EmptyTitle>{channel.name}</EmptyTitle>
                <EmptyDescription>
                  {memberIds.length === 0 ? (
                    <T>Add bots in the channel settings to start working.</T>
                  ) : lead ? (
                    <T>
                      Send a message to start. <Var>{lead.name}</Var> leads and hands work to the
                      others; @ a member to ask them directly.
                    </T>
                  ) : (
                    <T>Send a message to start; @ a member to ask them directly.</T>
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ChannelTimeline
              environmentId={environmentId}
              rows={rows}
              messages={allMessages}
              bots={bots}
              unreadFromId={unreadFromId}
              archived={channel.archived}
              actions={{ onReply: setReply, onDelete: (entry) => void onDelete(entry) }}
            />
          )}
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-4 empty:hidden">
        {working.length > 0 ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span aria-hidden className="size-1.5 rounded-full bg-success" />
            <span className="min-w-0 flex-1 truncate">
              {working.map((agentId, index) => {
                const threadId = summary?.threads?.find(
                  (thread) => thread.agentId == agentId,
                )?.threadId;
                return (
                  <Fragment key={agentId}>
                    {index > 0 ? ", " : null}
                    {threadId ? (
                      <Link
                        to="/$environmentId/$threadId"
                        params={{ environmentId, threadId }}
                        className="font-medium text-foreground underline-offset-2 hover:underline"
                      >
                        {nameOf(agentId)}
                      </Link>
                    ) : (
                      <span className="font-medium text-foreground">{nameOf(agentId)}</span>
                    )}
                  </Fragment>
                );
              })}{" "}
              {working.length === 1 ? (
                <T context="after a bot's name">is working</T>
              ) : (
                <T context="after several bots' names">are working</T>
              )}
            </span>
            {channel.archived ? null : (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  for (const task of running) void onTask(task.id, "stop");
                }}
              >
                <CircleStopIcon aria-hidden />
                <T>Stop</T>
              </Button>
            )}
          </div>
        ) : null}
        {(page.waits ?? []).map((wait) => (
          <p key={wait.taskId} className="text-xs text-muted-foreground">
            <WaitLine wait={wait} nameOf={nameOf} />
          </p>
        ))}
        {stopped.map((task) => (
          <section
            key={task.id}
            aria-label={gt`${{ name: nameOf(task.ownerAgentId) }}'s task stopped`}
            className="flex items-center gap-3 rounded-xl border bg-card px-3 py-2"
          >
            <div className="min-w-0 flex-1 text-xs">
              <p className="truncate">
                <span className="font-semibold">{nameOf(task.ownerAgentId)}</span>{" "}
                {task.instruction}
              </p>
              {task.error == OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR ? (
                <p className="text-muted-foreground">
                  <T>
                    Members handed this task to each other too many times. It stopped so it does not
                    loop.
                  </T>
                </p>
              ) : task.error ? (
                <p className="truncate text-muted-foreground">{task.error}</p>
              ) : null}
            </div>
            {channel.archived ? null : (
              <>
                {task.ownerAgentId === null || memberIds.includes(task.ownerAgentId) ? (
                  <Button size="xs" onClick={() => void onTask(task.id, "resume")}>
                    <T>Continue</T>
                  </Button>
                ) : null}
                <ReassignMenu
                  members={members.filter((member) => member.id !== task.ownerAgentId)}
                  onPick={(agentId) => void onTask(task.id, "reassign", agentId)}
                />
                <Button size="xs" variant="ghost" onClick={() => void onTask(task.id, "cancel")}>
                  <T>Cancel task</T>
                </Button>
              </>
            )}
          </section>
        ))}
      </div>

      {channel.archived ? (
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-4">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            <T>This channel was deleted. You can read it, but not post in it.</T>
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void lifecycle.restore(environmentId, channel)}
          >
            <T>Restore channel</T>
          </Button>
        </div>
      ) : (
        <ChannelComposer
          environmentId={environmentId}
          members={members}
          lead={lead}
          reply={reply}
          onCancelReply={() => setReply(null)}
          onSend={onSend}
        />
      )}

      <ChannelSettingsSheet
        open={settingsOpen}
        environmentId={environmentId}
        channel={channel}
        bots={bots}
      />
    </div>
  );
}

function ReassignMenu(props: {
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly onPick: (agentId: string) => void;
}) {
  if (props.members.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="ghost" />}>
        <T>Reassign</T>
      </MenuTrigger>
      <MenuPopup align="end" side="top">
        {props.members.map((member) => (
          <MenuItem key={member.id} onClick={() => props.onPick(member.id)}>
            {member.name}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function WaitLine(props: {
  readonly wait: NonNullable<OpenBotChannelPage["waits"]>[number];
  readonly nameOf: (id: string | null) => string;
}) {
  const { wait, nameOf } = props;
  const name = nameOf(wait.agentId);
  switch (wait.reason) {
    case "channel-full":
      return (
        <T>
          Waiting - <Var>{name}</Var> starts when a running task ends
        </T>
      );
    case "resource":
      return wait.resource === "browser" ? (
        <T>
          Waiting - <Var>{nameOf(wait.holderAgentId ?? null)}</Var> uses the browser before{" "}
          <Var>{name}</Var>
        </T>
      ) : (
        <T>
          Waiting - <Var>{nameOf(wait.holderAgentId ?? null)}</Var> uses the folder{" "}
          <Var>{wait.folderName ?? ""}</Var> before <Var>{name}</Var>
        </T>
      );
    case "agent-working":
      return (
        <T>
          Waiting - <Var>{name}</Var> starts after its current work
        </T>
      );
    case "agent-busy":
      return (
        <T>
          Waiting - <Var>{name}</Var> finishes another task first
        </T>
      );
  }
}
