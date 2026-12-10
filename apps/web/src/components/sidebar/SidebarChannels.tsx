import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OpenBotBot } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PlusIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";

import { openBotNamePalette } from "../../commandPaletteBus";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebarMobile,
} from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const SidebarSection = Schema.Literals(["code", "channels"]);
type SidebarSection = typeof SidebarSection.Type;

/**
 * Which half of the sidebar is open, kept per device. Without an OpenBot server there is
 * nothing in Channels, so the tabs hide and Code shows.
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
        value={[props.value]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "code" || value === "channels") props.onChange(value);
        }}
      >
        <Toggle value="code">
          <T context="sidebar section: projects and their threads">Code</T>
        </Toggle>
        <Toggle value="channels">
          <T context="sidebar section: bots and channels">Channels</T>
        </Toggle>
      </ToggleGroup>
    </div>
  );
}

/** Bots and, later, channels: everything OpenBot adds, apart from the code projects. */
export function ChannelsSidebar() {
  const environments = useOpenBotEnvironments();
  return (
    <SidebarContent className="min-h-full">
      {environments.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          <T>Connect an environment that runs OpenBot to see its bots.</T>
        </p>
      ) : (
        environments.map((environment) => (
          <EnvironmentBots
            key={environment.environmentId}
            environment={environment}
            showLabel={environments.length > 1}
          />
        ))
      )}
    </SidebarContent>
  );
}

function EnvironmentBots(props: {
  readonly environment: OpenBotEnvironment;
  readonly showLabel: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, label } = props.environment;
  const query = useEnvironmentQuery(
    serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    messages,
  );
  const bots = query.data?.bots ?? [];
  return (
    <SidebarGroup>
      <div className="flex h-7 items-center justify-between px-2 text-xs font-medium text-muted-foreground">
        <span className="truncate">{props.showLabel ? label : <T>Bots</T>}</span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`New bot`}
          onClick={() => openBotNamePalette({ kind: "create", environmentId })}
        >
          <PlusIcon aria-hidden />
        </Button>
      </div>
      {query.error !== null && query.data === null ? (
        <p className="px-2 py-1 text-xs text-destructive">{query.error}</p>
      ) : bots.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {query.isPending ? <T>Loading bots…</T> : <T>No bots yet.</T>}
        </p>
      ) : (
        <SidebarMenu>
          {bots.map((bot) => (
            <BotItem key={bot.id} environmentId={environmentId} bot={bot} />
          ))}
        </SidebarMenu>
      )}
    </SidebarGroup>
  );
}

function BotItem(props: { readonly environmentId: EnvironmentId; readonly bot: OpenBotBot }) {
  const gt = useGT();
  const { environmentId, bot } = props;
  const [open, setOpen] = useState(false);
  const handleNewThread = useNewThreadHandler();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const routeTarget = useThreadRouteTarget();
  const dms = useQuietThreadShells()
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.projectId === bot.projectId &&
        thread.archivedAt === null,
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const activeThreadId =
    routeTarget?.kind === "server" && routeTarget.threadRef.environmentId === environmentId
      ? routeTarget.threadRef.threadId
      : null;
  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  return (
    <SidebarMenuItem>
      <SidebarMenuButton aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <ChevronRightIcon
          aria-hidden
          className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-3xs font-semibold text-accent-foreground">
          {Array.from(bot.name)[0]?.toUpperCase()}
        </span>
        <span className="min-w-0 truncate text-foreground">{bot.name}</span>
        {bot.title.length > 0 ? (
          <span className="min-w-0 truncate text-xs font-normal">{bot.title}</span>
        ) : null}
      </SidebarMenuButton>
      {open ? (
        <SidebarMenuSub>
          {dms.map((thread) => (
            <SidebarMenuSubItem key={thread.id}>
              <SidebarMenuSubButton
                isActive={thread.id === activeThreadId}
                render={
                  <Link
                    to="/$environmentId/$threadId"
                    params={{ environmentId, threadId: thread.id }}
                    onClick={close}
                  />
                }
              >
                <span className="truncate">{thread.title}</span>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
          <SidebarMenuSubItem>
            <SidebarMenuSubButton
              render={<button type="button" />}
              aria-label={gt`New message to ${{ bot: bot.name }}`}
              onClick={() => {
                close();
                void handleNewThread(scopeProjectRef(environmentId, bot.projectId));
              }}
            >
              <SquarePenIcon aria-hidden className="size-3.5" />
              <span className="truncate">
                <T context="start a new direct conversation with a bot">New message</T>
              </span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        </SidebarMenuSub>
      ) : null}
    </SidebarMenuItem>
  );
}
