import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotBot } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  Code2Icon,
  PlusIcon,
  ServerIcon,
  SquarePenIcon,
} from "lucide-react";
import { type MouseEvent, useState } from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { openBotDialog, useRemoveBot } from "../BotDialog";
import { Button } from "../ui/button";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { SidebarChannels } from "./SidebarChannels";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const SidebarSection = Schema.Literals(["code", "bots"]);
type SidebarSection = typeof SidebarSection.Type;

/**
 * Which half of the sidebar is open, kept per device. Without an OpenBot server there is
 * nothing under Bots, so the tabs hide and Code shows.
 */
export function useSidebarSection() {
  const [stored, setSection] = useLocalStorage<SidebarSection, SidebarSection>(
    "t3code:sidebar-section",
    "code",
    SidebarSection,
  );
  const showTabs = useOpenBotEnvironments().length > 0;
  return { section: showTabs ? stored : "code", setSection, showTabs } as const;
}

export function SidebarSectionTabs(props: {
  readonly value: SidebarSection;
  readonly onChange: (value: SidebarSection) => void;
}) {
  const gt = useGT();
  return (
    <div className="px-2 pt-2">
      <ToggleGroup
        aria-label={gt`Sidebar section`}
        className="w-full *:flex-1"
        size="default"
        value={[props.value]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "code" || value === "bots") props.onChange(value);
        }}
      >
        <Toggle value="code">
          <Code2Icon aria-hidden />
          <T context="sidebar section: projects and their threads">Code</T>
        </Toggle>
        <Toggle value="bots">
          <BotIcon aria-hidden />
          <T context="sidebar section: bots, their DMs and channels">Bots</T>
        </Toggle>
      </ToggleGroup>
    </div>
  );
}

type ThreadShell = ReturnType<typeof useQuietThreadShells>[number];

/** Bots and channels: everything OpenBot adds, apart from the code projects. */
export function BotsSidebar() {
  const messages = useMessages();
  const environments = useOpenBotEnvironments();
  const [filter, setFilter] = useState<EnvironmentId | null>(null);
  const [expanded, setExpanded] = useState(true);
  const selected = environments.find((environment) => environment.environmentId === filter);
  const shown = selected === undefined ? environments : [selected];
  const createIn = selected ?? environments[0];

  const threads = useQuietThreadShells();
  const dmsByProject = new Map<string, ThreadShell[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    dmsByProject.set(key, [...(dmsByProject.get(key) ?? []), thread]);
  }
  const listed = shown.flatMap((environment) =>
    (AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? []).map((bot) => ({
      environment,
      bot,
      dms: (dmsByProject.get(`${environment.environmentId}:${bot.projectId}`) ?? []).toSorted(
        (left, right) => right.updatedAt.localeCompare(left.updatedAt),
      ),
    })),
  );
  const failures = shown.flatMap((environment) =>
    environment.bots._tag === "Failure"
      ? [
          {
            environment,
            message: formatEnvironmentQueryError(environment.bots.cause, messages),
          },
        ]
      : [],
  );
  const loading = shown.some((environment) => environment.bots._tag === "Initial");

  return (
    <>
      <div className="flex flex-col gap-2 px-2 pt-2">
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          disabled={createIn === undefined}
          onClick={() => {
            if (createIn !== undefined) {
              openBotDialog({ kind: "create", environmentId: createIn.environmentId });
            }
          }}
        >
          <PlusIcon aria-hidden />
          <T context="create a new bot">New bot</T>
        </Button>
        {environments.length > 1 ? (
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs-pill"
              variant={selected === undefined ? "default" : "outline"}
              aria-pressed={selected === undefined}
              onClick={() => setFilter(null)}
            >
              <T context="show bots from every environment">All</T>
            </Button>
            {environments.map((environment) => (
              <Button
                key={environment.environmentId}
                size="xs-pill"
                variant={selected === environment ? "default" : "outline"}
                aria-pressed={selected === environment}
                onClick={() => setFilter(environment.environmentId)}
              >
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
                <span className="max-w-28 truncate">{environment.label}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      <SidebarContent className="min-h-full">
        <SidebarGroup>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 shrink-0 transition-transform", !expanded && "-rotate-90")}
            />
            <BotIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left">
              <T>Bots</T>
            </span>
            <span className="text-xs tabular-nums">{listed.length}</span>
          </button>
          {expanded ? (
            <>
              {failures.map(({ environment, message }) => (
                <p key={environment.environmentId} className="px-2 py-1 text-xs text-destructive">
                  {environment.label}: {message}
                </p>
              ))}
              {listed.length === 0 && failures.length === 0 ? (
                <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
                  {loading ? <T>Loading bots…</T> : <T>No bots yet.</T>}
                </p>
              ) : (
                <ul className="mt-1 flex flex-col gap-0.5">
                  {listed.map(({ environment, bot, dms }) => (
                    <BotCard
                      key={`${environment.environmentId}:${bot.id}`}
                      environment={environment}
                      bot={bot}
                      dms={dms}
                    />
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </SidebarGroup>
        <SidebarChannels shown={shown} createIn={createIn} />
      </SidebarContent>
    </>
  );
}

function BotCard(props: {
  readonly environment: OpenBotEnvironment;
  readonly bot: OpenBotBot;
  readonly dms: ReadonlyArray<ThreadShell>;
}) {
  const gt = useGT();
  const { environment, bot, dms } = props;
  const environmentId: EnvironmentId = environment.environmentId;
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const routeTarget = useThreadRouteTarget();
  const activeThreadId =
    routeTarget?.kind === "server" && routeTarget.threadRef.environmentId === environmentId
      ? routeTarget.threadRef.threadId
      : null;
  const active = dms.some((thread) => thread.id === activeThreadId);
  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  const startDm = () => {
    close();
    void handleNewThread(scopeProjectRef(environmentId, bot.projectId));
  };
  const removeBot = useRemoveBot();
  const { copyToClipboard } = useCopyToClipboard<void>({
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: gt`Failed to copy path`,
        description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
      }),
  });
  const showMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          { id: "message", label: gt`New message`, icon: "message-square-plus" },
          { id: "edit", label: gt`Edit bot…`, icon: "pencil" },
          { id: "copy-path", label: gt`Copy path`, icon: "copy" },
          { id: "settings", label: gt`Bot settings`, icon: "settings" },
          {
            id: "remove",
            label: gt`Remove bot`,
            icon: "trash",
            destructive: true,
            separatorBefore: true,
          },
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      ),
    );
    if (clicked._tag === "Failure") return;
    switch (clicked.value) {
      case "message":
        return startDm();
      case "edit":
        return openBotDialog({ kind: "edit", environmentId, bot });
      case "copy-path":
        return copyToClipboard(bot.workspacePath);
      case "settings":
        close();
        return void navigate({ to: "/settings/bots" });
      case "remove":
        return void removeBot(environmentId, bot);
    }
  };
  const open = () => {
    const latest = dms[0];
    if (latest === undefined) return startDm();
    close();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: latest.id },
    });
  };

  return (
    <li className="group/bot relative">
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={open}
        onContextMenu={(event) => void showMenu(event)}
        onKeyDown={openContextMenuFromKeyboard}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg px-2 py-2 pe-9 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          active ? "bg-background shadow-xs/5 dark:bg-input/40" : "hover:bg-sidebar-row-hover",
        )}
      >
        <span
          aria-hidden
          className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-base font-semibold text-primary-foreground"
        >
          {Array.from(bot.name)[0]?.toUpperCase()}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="max-w-full shrink-0 truncate text-base font-semibold text-sidebar-foreground">
              {bot.name}
            </span>
            {bot.title.length > 0 ? (
              <span className="min-w-0 truncate rounded-md bg-muted px-1.5 py-px text-xs text-muted-foreground">
                {bot.title}
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-sidebar-muted-foreground">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
            <ServerIcon aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 truncate">{environment.label}</span>
          </span>
        </span>
      </button>
      <span className="absolute end-1.5 top-4 opacity-0 group-hover/bot:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`New message to ${{ bot: bot.name }}`}
          onClick={startDm}
        >
          <SquarePenIcon aria-hidden />
        </Button>
      </span>
      {active ? (
        <ul className="ms-7 mt-0.5 mb-1 flex flex-col gap-0.5 border-s border-sidebar-border ps-2">
          {dms.map((thread) => (
            <li key={thread.id}>
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: thread.id }}
                onClick={close}
                aria-current={thread.id === activeThreadId ? "page" : undefined}
                className={cn(
                  "flex h-7 items-center rounded-md px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  thread.id === activeThreadId
                    ? "bg-sidebar-row-selected text-sidebar-foreground"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <span className="truncate">{thread.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
